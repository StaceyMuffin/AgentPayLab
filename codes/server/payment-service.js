import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createWalletClient, http, erc20Abi, encodeFunctionData, formatEther, keccak256, isAddress, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { x402Client, x402HTTPClient } from '@x402/fetch';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { appendPaymentIdentifierToExtensions, PAYMENT_IDENTIFIER } from '@x402/extensions/payment-identifier';
import { chainClient, reconcileFinalizedAuthorization, verifyTestnetPayment } from './chain.js';
import { LIVE_NETWORK, TEST_USDC } from './adapters.js';
import { checkDelivery, DELIVERY_SCHEMA } from './delivery-receipt.js';

const MAX_AMOUNT = 100_000_000;
const now = () => new Date().toISOString();
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (message, code = 'INVALID_REQUEST', status = 400) => Object.assign(new Error(message), { code, status });
const validAmount = amount => Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_AMOUNT;
const safeId = id => typeof id === 'string' && id.length > 0 && id.length <= 200;

export function createPaymentService({ env = process.env, dbPath = resolve(env.AGENT_PAYMENTS_DB || 'data/agent-payments.sqlite'), rpcClient, walletClient, fetchImpl = fetch, timeoutMs = 45_000, reconcileIntervalMs = 0, finalityProbe = reconcileFinalizedAuthorization } = {}) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS session_budgets (session_id TEXT PRIMARY KEY,budget INTEGER NOT NULL,spent INTEGER NOT NULL DEFAULT 0,reserved INTEGER NOT NULL DEFAULT 0,revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS outgoing_payments (id TEXT PRIMARY KEY,session_id TEXT NOT NULL,kind TEXT NOT NULL,invoice_id TEXT UNIQUE,operation_id TEXT UNIQUE,binding TEXT NOT NULL,amount INTEGER NOT NULL,payer TEXT NOT NULL,pay_to TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,settled_at TEXT,tx_hash TEXT,error TEXT,verified INTEGER NOT NULL DEFAULT 0,evidence TEXT,delivery TEXT,title TEXT,headers TEXT,raw_tx TEXT,invoice TEXT,submitted INTEGER NOT NULL DEFAULT 0,nonce INTEGER);
    CREATE INDEX IF NOT EXISTS payment_session ON outgoing_payments(session_id,created_at);`);
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
  // A restart must never silently rerun an operation or release its reservation.
  db.prepare("UPDATE outgoing_payments SET status='unknown',error='进程重启；请恢复原付款或核验原交易。' WHERE status='pending'").run();
  const active = new Map();
  let closing;
  let rpc;
  const getRpc = () => rpc ||= rpcClient || chainClient(env);
  const account = () => {
    try { return privateKeyToAccount(env.X402_PRIVATE_KEY); }
    catch { throw fail('尚未配置有效的测试付款钱包。', 'NOT_CONFIGURED', 503); }
  };
  const receiver = () => {
    if (!isAddress(env.X402_PAY_TO || '') || same(env.X402_PAY_TO, zeroAddress)) throw fail('尚未配置有效的测试收款地址。', 'NOT_CONFIGURED', 503);
    return env.X402_PAY_TO;
  };
  const merchantBase = () => {
    let url;
    try {
      url = new URL(env.X402_MERCHANT_URL || 'http://127.0.0.1:4022');
      if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error();
    } catch { throw fail('新版账单服务须使用本机 X402_MERCHANT_URL。', 'NOT_CONFIGURED', 503); }
    return url;
  };
  const atomic = fn => { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; } };
  const ensureBudget = sessionId => {
    if (!safeId(sessionId)) throw fail('会话 ID 无效。');
    db.prepare('INSERT OR IGNORE INTO session_budgets(session_id,budget) VALUES(?,100000)').run(sessionId);
  };
  const getBudget = sessionId => {
    ensureBudget(sessionId);
    const row = db.prepare('SELECT * FROM session_budgets WHERE session_id=?').get(sessionId);
    return { budgetMicros: row.budget, spentMicros: row.spent, reservedMicros: row.reserved, revoked: Boolean(row.revoked) };
  };
  const setBudget = (sessionId, amount) => {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT) throw fail('会话预算须为 0–100 测试 USDC，最多 6 位小数。');
    ensureBudget(sessionId);
    if (!db.prepare('UPDATE session_budgets SET budget=? WHERE session_id=? AND spent+reserved<=?').run(amount, sessionId, amount).changes) throw fail('预算不能低于已支付与已预留金额。', 'BUDGET_BELOW_COMMITTED');
    return getBudget(sessionId);
  };
  const revoke = sessionId => { ensureBudget(sessionId); db.prepare('UPDATE session_budgets SET revoked=1 WHERE session_id=?').run(sessionId); return getBudget(sessionId); };
  const resume = sessionId => { ensureBudget(sessionId); db.prepare('UPDATE session_budgets SET revoked=0 WHERE session_id=?').run(sessionId); return getBudget(sessionId); };
  const rowById = id => {
    const row = db.prepare('SELECT * FROM outgoing_payments WHERE id=?').get(id);
    if (!row) throw fail('付款记录不存在。', 'NOT_FOUND', 404);
    return row;
  };
  const publicPayment = row => ({
    id: row.id, sessionId: row.session_id, kind: row.kind, ...(row.invoice_id ? { invoiceId: row.invoice_id } : {}),
    title: row.title || '', amountMicros: row.amount, payer: row.payer, payTo: row.pay_to, status: row.status,
    createdAt: row.created_at, ...(row.settled_at ? { settledAt: row.settled_at } : {}),
    ...(row.tx_hash ? { transactionHash: row.tx_hash } : {}), ...(row.error ? { error: row.error } : {}),
    verified: Boolean(row.verified), ...(row.evidence ? { evidence: JSON.parse(row.evidence) } : {}), ...(row.delivery ? { delivery: JSON.parse(row.delivery), deliveryConfirmed:JSON.parse(row.delivery).verified === true, dispute:JSON.parse(row.delivery).verified !== true } : {deliveryConfirmed:false,dispute:row.kind==='x402' && row.status==='settled'}),
  });
  const getPayment = id => publicPayment(rowById(id));
  const listPayments = ({ sessionId } = {}) => (sessionId
    ? db.prepare('SELECT * FROM outgoing_payments WHERE session_id=? ORDER BY created_at DESC,rowid DESC').all(sessionId)
    : db.prepare('SELECT * FROM outgoing_payments ORDER BY created_at DESC,rowid DESC').all()).map(publicPayment);
  const emit = (onEvent, type, message, details = {}) => { try { onEvent?.({ type, message, details }); } catch { /* telemetry cannot alter settlement */ } };
  const request = async (path, options = {}) => {
    const response = await fetchImpl(new URL(path, merchantBase()).href, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw fail(typeof body.error === 'string' ? body.error : '本地账单服务请求失败。', 'MERCHANT_ERROR', response.status);
    }
    return response.json();
  };
  const validateInvoice = invoice => {
    const expectedUrl = new URL(`/invoices/${encodeURIComponent(invoice.id)}/pay`, merchantBase()).href;
    if (!safeId(invoice.id) || !validAmount(invoice.amountMicros) || invoice.network !== LIVE_NETWORK || !same(invoice.token, TEST_USDC) || !same(invoice.payTo, receiver()) || invoice.resourceUrl !== expectedUrl) throw fail('账单的网络、币种、收款人、金额或资源地址不符合本地配置。', 'INVALID_INVOICE');
    return invoice;
  };
  const getInvoice = async id => validateInvoice(await request(`/agent/invoices/${encodeURIComponent(id)}`));
  const listInvoices = async () => {
    const invoices = await request('/agent/invoices');
    if (!Array.isArray(invoices)) throw fail('商户账单格式无效。', 'MERCHANT_ERROR', 503);
    return invoices.map(validateInvoice);
  };
  const createInvoice = async ({ title, amountMicros, description = '' }) => {
    if (typeof title !== 'string' || !title.trim() || title.length > 120 || typeof description !== 'string' || description.length > 2000 || !validAmount(amountMicros)) throw fail('账单标题、描述或金额无效。');
    return validateInvoice(await request('/agent/invoices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, amountMicros, description }) }));
  };
  const listServices = () => [
    { id: 'receipt-demo', title: '示例：测试付款回执', description: '创建并支付一张本地测试账单，交付付款回执；不会购买外部商品。', amountMicros: 1000 },
    { id: 'custom-invoice-demo', title: '示例：自定义收款账单', description: '可修改标题和金额，观察独立商户账本中的应收与实收；仅使用测试 USDC。', amountMicros: 5000 },
  ];
  const getWallets = async () => {
    const result = { network: LIVE_NETWORK, token: TEST_USDC, symbol: 'USDC', decimals: 6, wallets: [], errors: [] };
    let payer, payTo;
    try { payer = account().address; payTo = receiver(); } catch (error) { result.errors.push(error.message); return result; }
    try {
      const client = getRpc();
      if (await client.getChainId() !== 84532) throw new Error();
      const wallets = [{ id: 'payer', label: '付款钱包', address: payer }, { id: 'receiver', label: '收款钱包', address: payTo }];
      result.wallets = await Promise.all(wallets.map(async wallet => {
        const [balance, eth] = await Promise.all([client.readContract({ address: TEST_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [wallet.address] }), client.getBalance({ address: wallet.address })]);
        return { ...wallet, balanceMicros: balance.toString(), ethBalance: formatEther(eth) };
      }));
    } catch { result.wallets = [{ id: 'payer', label: '付款钱包', address: payer, balanceMicros: null, ethBalance: null }, { id: 'receiver', label: '收款钱包', address: payTo, balanceMicros: null, ethBalance: null }]; result.errors.push('无法读取 Base Sepolia 余额；未知余额不表示余额为零。'); }
    return result;
  };
  const reserve = (sessionId, amount) => {
    ensureBudget(sessionId);
    if (!db.prepare('UPDATE session_budgets SET reserved=reserved+? WHERE session_id=? AND revoked=0 AND spent+reserved+?<=budget').run(amount, sessionId, amount).changes) {
      const budget = getBudget(sessionId);
      throw fail(budget.revoked ? '会话已停止新付款。' : '会话可用预算不足。', budget.revoked ? 'SESSION_REVOKED' : 'BUDGET_EXCEEDED');
    }
  };
  const admit = input => atomic(() => {
    if (closing) throw fail('付款服务正在关闭。', 'SERVICE_CLOSING', 503);
    const existing = input.invoiceId
      ? db.prepare('SELECT * FROM outgoing_payments WHERE invoice_id=?').get(input.invoiceId)
      : db.prepare('SELECT * FROM outgoing_payments WHERE operation_id=?').get(input.operationId);
    if (existing) {
      if (existing.binding !== input.binding) throw fail('付款标识已绑定另一笔操作。', 'IDEMPOTENCY_CONFLICT', 409);
      if (existing.status === 'failed' && !existing.headers && !existing.raw_tx && !existing.submitted) {
        if (existing.session_id !== input.sessionId) throw fail('原操作属于另一会话，请在原会话重试。', 'SESSION_MISMATCH');
        if (input.kind === 'transfer' && db.prepare("SELECT id FROM outgoing_payments WHERE kind='transfer' AND lower(payer)=lower(?) AND status IN ('pending','unknown') AND id<>? LIMIT 1").get(input.payer, existing.id)) throw fail('付款钱包还有未决普通转账，请先处理原交易。', 'PAYER_NONCE_BUSY', 409);
        reserve(input.sessionId, input.amount);
        db.prepare("UPDATE outgoing_payments SET status='pending',error=NULL WHERE id=?").run(existing.id);
      }
      return rowById(existing.id);
    }
    if (input.kind === 'transfer' && db.prepare("SELECT id FROM outgoing_payments WHERE kind='transfer' AND lower(payer)=lower(?) AND status IN ('pending','unknown') LIMIT 1").get(input.payer)) throw fail('付款钱包还有未决普通转账；请先恢复或核验该笔交易，再发起新转账。', 'PAYER_NONCE_BUSY', 409);
    reserve(input.sessionId, input.amount);
    const id = `pay-${randomUUID()}`;
    db.prepare('INSERT INTO outgoing_payments(id,session_id,kind,invoice_id,operation_id,binding,amount,payer,pay_to,status,created_at,title,invoice) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, input.sessionId, input.kind, input.invoiceId || null, input.operationId || null, input.binding, input.amount, input.payer, input.payTo, 'pending', now(), input.title || '', input.invoice ? JSON.stringify(input.invoice) : null);
    return rowById(id);
  });
  const markUnknown = (id, message) => {
    db.prepare("UPDATE outgoing_payments SET status='unknown',error=? WHERE id=? AND status IN ('pending','unknown')").run(message, id);
    return getPayment(id);
  };
  const markFailed = (id, message) => atomic(() => {
    const row = rowById(id);
    if (['pending', 'unknown'].includes(row.status)) {
      db.prepare('UPDATE session_budgets SET reserved=reserved-? WHERE session_id=?').run(row.amount, row.session_id);
      db.prepare("UPDATE outgoing_payments SET status='failed',error=? WHERE id=?").run(message, id);
    }
    return getPayment(id);
  });
  const markSettled = (id, { transactionHash, delivery, evidence } = {}) => atomic(() => {
    const row = rowById(id);
    if (evidence) {
      const usedProof = db.prepare("SELECT id FROM outgoing_payments WHERE verified=1 AND lower(tx_hash)=lower(?) AND json_extract(evidence,'$.logIndex')=? AND id<>? LIMIT 1").get(transactionHash || row.tx_hash, evidence.logIndex, id);
      if (usedProof) throw fail('该链上 Transfer 已用于核验另一笔付款，不能重复归属。', 'PROOF_ALREADY_USED');
    }
    if (['pending', 'unknown'].includes(row.status)) {
      db.prepare('UPDATE session_budgets SET reserved=reserved-?,spent=spent+? WHERE session_id=?').run(row.amount, row.amount, row.session_id);
      db.prepare("UPDATE outgoing_payments SET status='settled',settled_at=?,error=NULL WHERE id=?").run(now(), id);
    }
    db.prepare('UPDATE outgoing_payments SET tx_hash=COALESCE(?,tx_hash),delivery=COALESCE(?,delivery),evidence=COALESCE(?,evidence),verified=CASE WHEN ? IS NOT NULL THEN 1 ELSE verified END WHERE id=?').run(transactionHash || null, delivery ? JSON.stringify(delivery) : null, evidence ? JSON.stringify(evidence) : null, evidence ? JSON.stringify(evidence) : null, id);
    return getPayment(id);
  });
  const runOnce = (id, fn) => {
    if (active.has(id)) return active.get(id);
    if (closing) throw fail('付款服务正在关闭。', 'SERVICE_CLOSING', 503);
    const pending = Promise.resolve().then(fn).finally(() => active.delete(id));
    active.set(id, pending);
    return pending;
  };
  const checkEvidence = async row => {
    const client = getRpc();
    if (await client.getChainId() !== 84532) throw fail('RPC 网络不是 Base Sepolia。', 'RPC_NETWORK');
    const receipt = await client.getTransactionReceipt({ hash: row.tx_hash });
    if (!same(receipt.transactionHash, row.tx_hash)) throw fail('RPC 回执与原交易不一致。', 'INVALID_RECEIPT');
    if (receipt.status === 'reverted') return { reverted: true };
    if (receipt.status !== 'success') throw fail('交易尚未成功确认。', 'RECEIPT_PENDING');
    let nonce;
    if(row.kind==='x402') {
      const headers=JSON.parse(row.headers || '{}');
      const payload=JSON.parse(Buffer.from(headers['PAYMENT-SIGNATURE'] || headers['payment-signature'] || '', 'base64').toString('utf8'));
      const authorization=payload.payload?.authorization;
      if(!authorization || !same(authorization.from,row.payer) || !same(authorization.to,row.pay_to) || authorization.value!==String(row.amount) || !/^0x[0-9a-f]{64}$/i.test(authorization.nonce || '')) throw fail('原支付授权与账单绑定不一致。','INVALID_AUTHORIZATION');
      nonce=authorization.nonce;
    }
    return verifyTestnetPayment({transactionHash:row.tx_hash,payer:row.payer,payTo:row.pay_to,amountMicros:row.amount,nonce,client,allowVariableAmount:true});
  };
  const verifyPaymentCore = async id => {
    const row = rowById(id);
    if (!row.tx_hash) throw fail('尚无原交易哈希，不能独立核验；请恢复原付款响应。', 'NO_TRANSACTION_HASH');
    try {
      const evidence = await checkEvidence(row);
      if (evidence.reverted) {
        if (row.status === 'settled') {
          db.prepare('UPDATE outgoing_payments SET verified=0,error=? WHERE id=?').run('原结算回执与 RPC 回滚证据冲突，需人工核查；不会自动创建另一笔付款。', id);
          return getPayment(id);
        }
        return markFailed(id, 'RPC 已确认原交易回滚，USDC 未转出；gas 不计入任务预算。');
      }
      return markSettled(id, { transactionHash: row.tx_hash, evidence });
    } catch (error) {
      db.prepare("UPDATE outgoing_payments SET error=?,status=CASE WHEN status='pending' THEN 'unknown' ELSE status END WHERE id=?").run(error.code ? error.message : 'RPC 暂时无法确认原交易；不能据此释放预留或重新付款。', id);
      return getPayment(id);
    }
  };
  const verifyPayment = id => runOnce(`verify:${id}`, () => verifyPaymentCore(id));
  const executeInvoice = async (id, { allowSigning = false, onEvent } = {}) => {
    let row = rowById(id);
    if (row.status === 'failed' || (row.status === 'settled' && JSON.parse(row.delivery || '{}').verified === true)) return getPayment(id);
    try {
      const invoice = JSON.parse(row.invoice);
      validateInvoice(invoice);
      const signer = account();
      if (!same(signer.address, row.payer)) throw fail('当前付款钱包与原授权不一致。', 'WALLET_CHANGED');
      const sdk = new x402Client().register(LIVE_NETWORK, new ExactEvmScheme(signer));
      const httpClient = new x402HTTPClient(sdk);
      let headers = row.headers ? JSON.parse(row.headers) : null;
      if (!headers) {
        if (!allowSigning || row.submitted || getBudget(row.session_id).revoked) return markUnknown(id, '原操作尚未保存支付授权；恢复或已撤销的会话不会新签名，请在原会话明确恢复准入后再发起该账单付款。');
        const challenge = await fetchImpl(invoice.resourceUrl, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
        if (challenge.status !== 402) throw fail('商户未返回原账单的 HTTP 402 报价，尚未签名。', 'QUOTE_REJECTED');
        const required = httpClient.getPaymentRequiredResponse(name => challenge.headers.get(name));
        if (required.x402Version !== 2 || required.resource?.url !== invoice.resourceUrl || !required.extensions?.[PAYMENT_IDENTIFIER]) throw fail('商户报价缺少正确的资源绑定或幂等扩展。', 'QUOTE_REJECTED');
        if (!same(required.extensions?.[DELIVERY_SCHEMA]?.info?.signer, env.X402_RECEIPT_SIGNER || receiver())) throw fail('商户未提供可信的签名交付凭证，尚未付款。', 'QUOTE_REJECTED');
        sdk.onBeforePaymentCreation(async ({ selectedRequirements: r, paymentRequired }) => {
          if (r.scheme !== 'exact' || r.network !== LIVE_NETWORK || r.amount !== String(row.amount) || !same(r.asset, TEST_USDC) || !same(r.payTo, row.pay_to)) return { abort: true, reason: '报价不符合账单授权范围。' };
          appendPaymentIdentifierToExtensions(paymentRequired.extensions, `pay_${createHash('sha256').update(id).digest('hex').slice(0, 32)}`);
        });
        headers = httpClient.encodePaymentSignatureHeader(await sdk.createPaymentPayload(required));
        db.prepare('UPDATE outgoing_payments SET headers=? WHERE id=?').run(JSON.stringify(headers), id);
      }
      db.prepare('UPDATE outgoing_payments SET submitted=1 WHERE id=?').run(id);
      emit(onEvent, 'payment_submitted', '已提交原 x402 授权，等待结算回执。', { paymentId: id, invoiceId: row.invoice_id });
      const response = await fetchImpl(invoice.resourceUrl, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { ...headers, Accept: 'application/json' } });
      let receipt;
      try { receipt = httpClient.getPaymentSettleResponse(name => response.headers.get(name)); } catch { return markUnknown(id, '付款响应未提供结算回执；已保留原授权和预算预留。'); }
      const receiptMatches = receipt.network === LIVE_NETWORK && (!receipt.payer || same(receipt.payer, row.payer)) && (receipt.amount === undefined || receipt.amount === String(row.amount));
      if (receiptMatches && /^0x[0-9a-fA-F]{64}$/.test(receipt.transaction || '')) db.prepare('UPDATE outgoing_payments SET tx_hash=? WHERE id=?').run(receipt.transaction, id);
      if (!receipt.success || !receiptMatches || !/^0x[0-9a-fA-F]{64}$/.test(receipt.transaction || '')) return markUnknown(id, '结算回执尚未确认成功或与授权不符，请恢复或核验原付款。');
      const body = await response.json().catch(()=>null);
      const proof = await checkDelivery({ body, settlement:receipt,
        binding:{ paymentId:`pay_${createHash('sha256').update(id).digest('hex').slice(0,32)}`, transaction:receipt.transaction, resourceUrl:invoice.resourceUrl, payer:row.payer, payTo:row.pay_to, asset:TEST_USDC, amountMicros:row.amount, network:LIVE_NETWORK },
        signer:env.X402_RECEIPT_SIGNER || receiver(),
        validateData:data=>response.ok && body?.invoiceId===row.invoice_id && data?.type==='test-payment-receipt' && data.invoiceId===row.invoice_id && data.amountMicros===row.amount && data.title===invoice.title && data.description===invoice.description,
      });
      // Money and delivery are separate facts. Invalid delivery opens a dispute,
      // but cannot erase an accepted payment or permit a second payment.
      const result = markSettled(id, { transactionHash:receipt.transaction, delivery:{...proof,...(proof.verified ? {data:body.data} : {})} });
      emit(onEvent, proof.verified ? 'payment_settled' : 'delivery_disputed', proof.verified ? '账单数据和签名收据均已验证，可进一步独立核验链上付款。' : '商户回报结算成功，但交付证据不完整，已开启争议，禁止重复付款。', { paymentId:id, transactionHash:receipt.transaction, deliveryConfirmed:proof.verified });
      return result;
    } catch (error) {
      row = rowById(id);
      const message = error.code ? error.message : '付款请求未完成，请检查本地服务或连接。';
      return row.headers || row.submitted ? markUnknown(id, `${message} 原授权与预留已保留。`) : markFailed(id, message);
    }
  };
  const payInvoice = async ({ sessionId, invoiceId, onEvent }) => {
    if (!safeId(invoiceId)) throw fail('账单 ID 无效。');
    const existing = db.prepare('SELECT * FROM outgoing_payments WHERE invoice_id=?').get(invoiceId);
    if (existing && existing.status !== 'failed') {
      // Another session may inspect the existing result, but may not resume its
      // authority or create a missing signature on the original session's budget.
      if (existing.session_id !== sessionId) return getPayment(existing.id);
      return runOnce(existing.id, () => executeInvoice(existing.id, { allowSigning: !getBudget(sessionId).revoked, onEvent }));
    }
    const invoice = await getInvoice(invoiceId);
    if (invoice.status !== 'unpaid') throw fail('该账单已有付款或正在处理中；不能创建另一笔付款。', 'INVOICE_ALREADY_CLAIMED', 409);
    if (env.X402_ENABLED !== 'true') throw fail('尚未启用测试网付款。', 'NOT_CONFIGURED', 503);
    const payer = account().address;
    const row = admit({ sessionId, kind: 'x402', invoiceId, binding: JSON.stringify({ invoiceId, amount: invoice.amountMicros, payer: payer.toLowerCase(), payTo: invoice.payTo.toLowerCase(), url: invoice.resourceUrl }), amount: invoice.amountMicros, payer, payTo: invoice.payTo, title: invoice.title, invoice });
    emit(onEvent, 'budget_reserved', '已为账单原子预留预算。', { paymentId: row.id, amountMicros: row.amount });
    return runOnce(row.id, () => executeInvoice(row.id, { allowSigning: true, onEvent }));
  };
  const executeTransfer = async (id, { allowSigning = false, onEvent } = {}) => {
    let row = rowById(id);
    if (['settled', 'failed'].includes(row.status)) return getPayment(id);
    try {
      const signer = account();
      if (!same(signer.address, row.payer)) throw fail('当前付款钱包与原转账不一致。', 'WALLET_CHANGED');
      const client = getRpc();
      if (await client.getChainId() !== 84532) throw fail('RPC 网络不是 Base Sepolia。', 'RPC_NETWORK');
      if (!row.raw_tx) {
        if (!allowSigning || row.submitted || getBudget(row.session_id).revoked) return markUnknown(id, '原转账尚未保存签名交易；恢复或已撤销的会话不会创建新签名。');
        const [tokenBalance, eth, pendingNonce] = await Promise.all([
          client.readContract({ address: TEST_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [row.payer] }),
          client.getBalance({ address: row.payer }), client.getTransactionCount({ address: row.payer, blockTag: 'pending' }),
        ]);
        if (tokenBalance < BigInt(row.amount)) throw fail('付款钱包的测试 USDC 余额不足。', 'INSUFFICIENT_TOKEN');
        if (eth <= 0n) throw fail('普通转账需要 Base Sepolia 测试 ETH 支付 gas；当前余额不足，尚未签名或付款。', 'INSUFFICIENT_GAS');
        const nonceRow = db.prepare('SELECT MAX(nonce) AS nonce FROM outgoing_payments WHERE lower(payer)=lower(?) AND raw_tx IS NOT NULL').get(row.payer);
        const nonce = Math.max(pendingNonce, nonceRow.nonce === null ? 0 : nonceRow.nonce + 1);
        const wallet = walletClient || createWalletClient({ account: signer, chain: baseSepolia, transport: http(env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org', { timeout: 12_000, retryCount: 0 }) });
        const request = await wallet.prepareTransactionRequest({ account: signer, chain: baseSepolia, to: TEST_USDC, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [row.pay_to, BigInt(row.amount)] }), nonce });
        if (!request.gas || !(request.maxFeePerGas || request.gasPrice) || request.gas * (request.maxFeePerGas || request.gasPrice) > eth) throw fail('测试 ETH 不足以覆盖该转账的 gas 上限；尚未签名或付款。', 'INSUFFICIENT_GAS');
        const raw = await wallet.signTransaction(request);
        const hash = keccak256(raw);
        // The raw transaction is private journal data and is never returned by APIs.
        db.prepare('UPDATE outgoing_payments SET raw_tx=?,tx_hash=?,nonce=? WHERE id=?').run(raw, hash, nonce, id);
        row = rowById(id);
      }
      db.prepare('UPDATE outgoing_payments SET submitted=1 WHERE id=?').run(id);
      emit(onEvent, 'payment_submitted', '已广播原始签名转账，等待链上确认。', { paymentId: id, transactionHash: row.tx_hash });
      try { await client.sendRawTransaction({ serializedTransaction: row.raw_tx }); } catch { /* Already known and ambiguous RPC errors require the same receipt lookup. */ }
      try { await client.waitForTransactionReceipt({ hash: row.tx_hash, timeout: 20_000, confirmations: 1 }); } catch { return markUnknown(id, '链上回执尚未可用；原始签名交易与预算预留已保留。'); }
      return verifyPaymentCore(id);
    } catch (error) {
      row = rowById(id);
      const message = error.code ? error.message : '普通转账暂未完成，请检查 RPC 连接与 gas。';
      return row.raw_tx || row.submitted ? markUnknown(id, `${message} 只能恢复原交易。`) : markFailed(id, message);
    }
  };
  const transfer = async ({ sessionId, to, amountMicros, memo = '', operationId, onEvent }) => {
    if (!validAmount(amountMicros) || !safeId(operationId) || typeof memo !== 'string' || memo.length > 500 || !isAddress(to)) throw fail('转账地址、金额或操作标识无效。');
    const payer = account().address;
    if ([payer, zeroAddress, TEST_USDC].some(address => same(address, to))) throw fail('收款人不能是付款钱包、零地址或 USDC 合约。');
    if (env.X402_ENABLED !== 'true') throw fail('尚未启用测试网付款。', 'NOT_CONFIGURED', 503);
    const row = admit({ sessionId, kind: 'transfer', operationId, binding: JSON.stringify({ sessionId, to: to.toLowerCase(), amount: amountMicros, memo, payer: payer.toLowerCase() }), amount: amountMicros, payer, payTo: to, title: memo || '测试 USDC 普通转账' });
    emit(onEvent, 'budget_reserved', '已为普通转账原子预留预算。', { paymentId: row.id, amountMicros: row.amount });
    return runOnce(row.id, () => executeTransfer(row.id, { allowSigning: true, onEvent }));
  };
  const recoverPayment = async ({ sessionId, paymentId, onEvent }) => {
    const row = rowById(paymentId);
    if (row.session_id !== sessionId) throw fail('请在原付款所属会话中恢复操作。', 'SESSION_MISMATCH');
    return runOnce(row.id, () => row.kind === 'transfer' ? executeTransfer(row.id, { onEvent }) : executeInvoice(row.id, { onEvent }));
  };
  const reconcilePayment = id => runOnce(id, async () => {
    const row = rowById(id);
    if (!['pending','unknown'].includes(row.status)) return getPayment(id);
    if (row.kind === 'transfer') return row.tx_hash ? verifyPaymentCore(id) : getPayment(id);
    if (!row.headers) return getPayment(id);
    try {
      const headers = JSON.parse(row.headers);
      const payload = JSON.parse(Buffer.from(headers['PAYMENT-SIGNATURE'] || headers['payment-signature'],'base64').toString('utf8'));
      const a = payload.payload?.authorization;
      if (!a || !same(a.from,row.payer) || !same(a.to,row.pay_to) || a.value!==String(row.amount)) return getPayment(id);
      const proof = await finalityProbe({ authorization:{paymentId:id,payer:row.payer,payTo:row.pay_to,amountMicros:row.amount,nonce:a.nonce,validBefore:Number(a.validBefore)}, transactionHint:row.tx_hash,client:getRpc(),env,allowVariableAmount:true });
      if(proof.outcome==='expired_unpaid') return markFailed(id,'最终确认区块证明原授权已过期且未使用，预算预留已释放。');
      if(proof.outcome==='settled' && proof.transfer?.verified) return markSettled(id,{transactionHash:proof.transactionHash,evidence:proof.transfer});
    } catch { /* Unknown chain state retains the original authorization and reserve. */ }
    return getPayment(id);
  });
  let reconciling = false;
  const reconcilePending = async () => {
    if (closing || reconciling) return;
    reconciling = true;
    try {
      const rows = db.prepare("SELECT id FROM outgoing_payments WHERE status='unknown' ORDER BY created_at LIMIT 20").all();
      for(const row of rows) {if(closing) break; await reconcilePayment(row.id);}
    } finally {reconciling=false;}
  };
  const timer = env.X402_ENABLED==='true' && reconcileIntervalMs>0 ? setInterval(()=>{reconcilePending().catch(()=>{});},Math.max(1000,reconcileIntervalMs)) : null;
  timer?.unref();
  const close = () => {clearInterval(timer);return closing ||= Promise.allSettled([...active.values()]).then(() => db.close());};
  return { setBudget, getBudget, revoke, resume, getWallets, listServices, createInvoice, listInvoices, getInvoice, payInvoice, transfer, listPayments, getPayment, recoverPayment, verifyPayment, reconcilePayment, close };
}
