import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { encodeEventTopics, encodeAbiParameters, erc20Abi, keccak256, parseAbiItem } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createPaymentService } from '../server/payment-service.js';
import { createLiveMerchantApp } from '../server/live-merchant.js';
import { LIVE_NETWORK, TEST_USDC } from '../server/adapters.js';

const KEY = `0x${'11'.repeat(32)}`; // Public fixture, never fund.
const PAYER = privateKeyToAccount(KEY).address;
const RECEIVER_KEY = `0x${'22'.repeat(32)}`; // Public fixture, never fund.
const RECEIVER = privateKeyToAccount(RECEIVER_KEY).address;
const RAW = '0xdeadbeef';
const HASH = keccak256(RAW);
const AUTH_USED = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
const baseEnv = { X402_ENABLED: 'true', X402_PRIVATE_KEY: KEY, X402_PAY_TO: RECEIVER };

function receipt(hash, amount = 5000, to = RECEIVER, nonce) {
  return { transactionHash: hash, status: 'success', blockNumber: 100n, logs: [{
    address: TEST_USDC, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: PAYER, to } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [BigInt(amount)]), logIndex: 0,
  }, ...(nonce ? [{address:TEST_USDC,topics:encodeEventTopics({abi:[AUTH_USED],eventName:'AuthorizationUsed',args:{authorizer:PAYER,nonce}}),data:'0x',logIndex:1}] : [])] };
}

function rpcFixture({ eth = 1_000_000_000_000_000n, unknownFirst = false, amount = 5000 } = {}) {
  const sent = [];
  let waits = 0, signed = 0, prepared = 0;
  const rpc = {
    getChainId: async () => 84532,
    readContract: async () => 1_000_000n,
    getBalance: async () => eth,
    getTransactionCount: async () => 7,
    getBlockNumber: async () => 102n,
    getTransactionReceipt: async ({ hash }) => receipt(hash, amount),
    sendRawTransaction: async ({ serializedTransaction }) => { sent.push(serializedTransaction); return HASH; },
    waitForTransactionReceipt: async () => { if (unknownFirst && ++waits === 1) throw new Error('receipt timeout'); return receipt(HASH, amount); },
  };
  const wallet = {
    prepareTransactionRequest: async request => { prepared++; return { ...request, gas: 60_000n, maxFeePerGas: 100n, chainId: 84532 }; },
    signTransaction: async () => { signed++; return RAW; },
  };
  return { rpc, wallet, sent, signed: () => signed, prepared: () => prepared };
}

async function merchantFixture(t, { rejectFirstVerification = false, failFirstSettlement = false, settlementGate } = {}) {
  let settles = 0;
  let settlementAttempts = 0;
  let verifications = 0;
  const receipts = new Map();
  const merchant = await createLiveMerchantApp({ payTo: RECEIVER, receiptPrivateKey:RECEIVER_KEY, expectedReceiptSigner:RECEIVER, dbPath: ':memory:', facilitatorClient: {
    getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: LIVE_NETWORK }], extensions: [], signers: {} }),
    verify: async () => rejectFirstVerification && ++verifications === 1 ? { isValid: false, invalidReason: 'invalid_signature' } : { isValid: true, payer: PAYER },
    settle: async (_payload, requirements) => {
      settlementAttempts++;
      if (failFirstSettlement && settlementAttempts === 1) throw new Error('private request details must not be logged');
      if (settlementGate) await settlementGate();
      const hash = `0x${(++settles).toString(16).padStart(64, '0')}`;
      receipts.set(hash, receipt(hash, Number(requirements.amount), requirements.payTo, _payload.payload.authorization.nonce));
      return { success: true, transaction: hash, network: LIVE_NETWORK, payer: PAYER, amount: requirements.amount };
    },
  } });
  const server = merchant.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'agent-payment-service-'));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); merchant.close(); rmSync(dir, { recursive: true, force: true }); });
  const rpc = rpcFixture().rpc;
  rpc.getTransactionReceipt = async ({ hash }) => { if (!receipts.has(hash)) throw new Error('not found'); return receipts.get(hash); };
  return { env: { ...baseEnv, X402_MERCHANT_URL: url }, dir, url, rpc, merchant, settles: () => settles, settlementAttempts: () => settlementAttempts };
}

test('variable invoice payment uses real x402 handshake and independent merchant ledger', async t => {
  const f = await merchantFixture(t);
  const service = createPaymentService({ env: f.env, dbPath: ':memory:', rpcClient: f.rpc });
  t.after(() => service.close());
  service.setBudget('session-a', 10_000);
  const invoice = await service.createInvoice({ title: '可变金额测试', amountMicros: 7123, description: '固定测试账单' });
  assert.equal(invoice.status, 'unpaid');
  assert.equal(f.settles(), 0);
  const payment = await service.payInvoice({ sessionId: 'session-a', invoiceId: invoice.id });
  assert.equal(payment.status, 'settled', payment.error);
  assert.equal(payment.amountMicros, 7123);
  assert.equal(payment.verified, false);
  assert.equal(payment.deliveryConfirmed, true);
  assert.equal(payment.dispute, false);
  assert.equal(payment.delivery.bindingValid, true);
  const merchantRecord = await service.getInvoice(invoice.id);
  assert.equal(merchantRecord.status, 'paid');
  assert.equal(merchantRecord.transactionHash, payment.transactionHash);
  const verified = await service.verifyPayment(payment.id);
  assert.equal(verified.verified, true);
  assert.equal(verified.evidence.amountMicros, 7123);
  assert.deepEqual(service.getBudget('session-a'), { budgetMicros: 10_000, spentMicros: 7123, reservedMicros: 0, revoked: false });
  const repeat = await service.payInvoice({ sessionId: 'another-session', invoiceId: invoice.id });
  assert.equal(repeat.id, payment.id);
  assert.equal(f.settles(), 1);
  assert.equal(service.getBudget('another-session').spentMicros, 0);
});

test('lost x402 response recovers original signed authorization after restart and revocation', async t => {
  const f = await merchantFixture(t);
  const dbPath = join(f.dir, 'payments.sqlite');
  const sent = [];
  let lost = false;
  let service = createPaymentService({ env: f.env, dbPath, rpcClient: f.rpc, fetchImpl: async (url, options) => {
    const response = await fetch(url, options);
    if (options?.headers?.['PAYMENT-SIGNATURE']) {
      sent.push(options.headers['PAYMENT-SIGNATURE']);
      if (!lost) { lost = true; await response.text(); throw new Error('injected lost response'); }
    }
    return response;
  } });
  const invoice = await service.createInvoice({ title: '丢失响应', amountMicros: 5000 });
  const unknown = await service.payInvoice({ sessionId: 'session', invoiceId: invoice.id });
  assert.equal(unknown.status, 'unknown');
  assert.equal(service.getBudget('session').reservedMicros, 5000);
  assert.equal((await service.getInvoice(invoice.id)).status, 'paid');
  service.revoke('session');
  service.close();
  service = createPaymentService({ env: f.env, dbPath, rpcClient: f.rpc, fetchImpl: async (url, options) => { if (options?.headers?.['PAYMENT-SIGNATURE']) sent.push(options.headers['PAYMENT-SIGNATURE']); return fetch(url, options); } });
  t.after(() => service.close());
  const recovered = await service.recoverPayment({ sessionId: 'session', paymentId: unknown.id });
  assert.equal(recovered.status, 'settled');
  assert.equal(sent[0], sent[1]);
  assert.equal(f.settles(), 1);
  assert.equal(service.getBudget('session').revoked, true);
  service.resume('session');
  assert.equal(service.getBudget('session').revoked, false);
  const publicText = JSON.stringify(service.listPayments());
  assert.equal(publicText.includes(KEY), false);
  assert.equal(publicText.includes('PAYMENT-SIGNATURE'), false);
});

test('atomic budget reservations block concurrent overspending and lower-budget updates', async t => {
  const f = await merchantFixture(t);
  const service = createPaymentService({ env: f.env, dbPath: ':memory:' });
  t.after(() => service.close());
  service.setBudget('concurrent', 8000);
  const invoices = await Promise.all([1, 2, 3].map(n => service.createInvoice({ title: `并发 ${n}`, amountMicros: 4000 })));
  const outcomes = await Promise.allSettled(invoices.map(invoice => service.payInvoice({ sessionId: 'concurrent', invoiceId: invoice.id })));
  assert.equal(outcomes.filter(r => r.status === 'fulfilled' && r.value.status === 'settled').length, 2);
  assert.equal(outcomes.filter(r => r.status === 'rejected' && r.reason.code === 'BUDGET_EXCEEDED').length, 1);
  assert.equal(service.getBudget('concurrent').spentMicros, 8000);
  assert.throws(() => service.setBudget('concurrent', 7000), { code: 'BUDGET_BELOW_COMMITTED' });
  service.revoke('new-session');
  const unpaid = invoices.find(invoice => !service.listPayments().some(payment => payment.invoiceId === invoice.id));
  await assert.rejects(service.payInvoice({ sessionId: 'new-session', invoiceId: unpaid.id }), { code: 'SESSION_REVOKED' });
});

test('merchant rejects cross-site invoice writes and exposes read-only health capability', async t => {
  const f = await merchantFixture(t);
  const health = await (await fetch(`${f.url}/health`)).json();
  assert.equal(health.agentPayments, true);
  const response = await fetch(`${f.url}/agent/invoices`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'should not exist', amountMicros: 1000 }) });
  assert.equal(response.status, 403);
  assert.deepEqual(await (await fetch(`${f.url}/agent/invoices`)).json(), []);
});

test('verification rejection never locks an unpaid invoice; recovery reuses original authorization', async t => {
  const f = await merchantFixture(t, { rejectFirstVerification: true });
  const signatures = [];
  const service = createPaymentService({ env: f.env, dbPath: ':memory:', fetchImpl: async (url, options) => {
    if (options?.headers?.['PAYMENT-SIGNATURE']) signatures.push(options.headers['PAYMENT-SIGNATURE']);
    return fetch(url, options);
  } });
  t.after(() => service.close());
  const invoice = await service.createInvoice({ title: '验签失败恢复', amountMicros: 1000 });
  const first = await service.payInvoice({ sessionId: 'verify-retry', invoiceId: invoice.id });
  assert.equal(first.status, 'unknown');
  assert.equal((await service.getInvoice(invoice.id)).status, 'unpaid');
  assert.equal(f.merchant.ledger().length, 0);
  assert.equal(f.settles(), 0);
  const recovered = await service.recoverPayment({ sessionId: 'verify-retry', paymentId: first.id });
  assert.equal(recovered.status, 'settled', recovered.error);
  assert.equal(signatures[0], signatures[1]);
  assert.equal(f.settles(), 1);
});

test('ambiguous facilitator failure keeps original authorization and reserve without resettling', async t => {
  const f = await merchantFixture(t, { failFirstSettlement: true });
  const signatures = [];
  const service = createPaymentService({ env: f.env, dbPath: ':memory:', fetchImpl: async (url, options) => {
    if (options?.headers?.['PAYMENT-SIGNATURE']) signatures.push(options.headers['PAYMENT-SIGNATURE']);
    return fetch(url, options);
  } });
  t.after(() => service.close());
  const invoice = await service.createInvoice({ title: '恢复原结算', amountMicros: 3000 });
  const first = await service.payInvoice({ sessionId: 'original-recovery', invoiceId: invoice.id });
  assert.equal(first.status, 'unknown');
  assert.equal((await service.getInvoice(invoice.id)).status, 'pending');
  assert.equal(f.settles(), 0);
  assert.equal(f.settlementAttempts(), 1);
  assert.equal(f.merchant.ledger()[0].state, 'pending');
  const forged = JSON.parse(Buffer.from(signatures[0], 'base64').toString('utf8'));
  forged.payload.authorization.value = '4000';
  const denied = await fetch(invoice.resourceUrl, { headers: { 'PAYMENT-SIGNATURE': Buffer.from(JSON.stringify(forged)).toString('base64') } });
  assert.equal(denied.status, 409);
  assert.equal(f.settlementAttempts(), 1);
  const recovered = await service.recoverPayment({ sessionId: 'original-recovery', paymentId: first.id });
  assert.equal(recovered.status, 'unknown', recovered.error);
  assert.equal(signatures[0], signatures[1]);
  assert.equal(f.settlementAttempts(), 1);
  assert.equal(f.settles(), 0);
  assert.equal(service.getBudget('original-recovery').spentMicros, 0);
  assert.equal(service.getBudget('original-recovery').reservedMicros, 3000);
});

test('merchant does not retry an original authorization while its first settlement is still running', async t => {
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const begun = new Promise(resolve => { entered = resolve; });
  const f = await merchantFixture(t, { settlementGate: async () => { entered(); await gate; } });
  let signature;
  const service = createPaymentService({ env: f.env, dbPath: ':memory:', fetchImpl: async (url, options) => {
    signature ||= options?.headers?.['PAYMENT-SIGNATURE'];
    return fetch(url, options);
  } });
  t.after(() => service.close());
  const invoice = await service.createInvoice({ title: '结算进行中', amountMicros: 1000 });
  const first = service.payInvoice({ sessionId: 'still-running', invoiceId: invoice.id });
  await begun;
  const duplicate = await fetch(invoice.resourceUrl, { headers: { 'PAYMENT-SIGNATURE': signature } });
  assert.equal(duplicate.status, 409);
  assert.equal(f.settlementAttempts(), 1);
  release();
  assert.equal((await first).status, 'settled');
  assert.equal(f.settles(), 1);
});

test('a revoked interrupted admission cannot be signed by another session or recovery', async t => {
  const f = await merchantFixture(t);
  const path = join(f.dir, 'admission.sqlite');
  let service = createPaymentService({ env: f.env, dbPath: path, fetchImpl: async (url, options) => {
    if (url.includes('/invoices/') && url.endsWith('/pay')) throw new Error('stop before authorization');
    return fetch(url, options);
  } });
  const invoice = await service.createInvoice({ title: '中断的准入', amountMicros: 1000 });
  const operation = await service.payInvoice({ sessionId: 'original', invoiceId: invoice.id });
  await service.close();
  // Reconstruct a crash immediately after durable admission, before any signing.
  const seed = new DatabaseSync(path);
  seed.prepare("UPDATE outgoing_payments SET status='unknown',error='interrupted' WHERE id=?").run(operation.id);
  seed.prepare('UPDATE session_budgets SET reserved=1000,revoked=1 WHERE session_id=?').run('original');
  seed.close();
  service = createPaymentService({ env: f.env, dbPath: path, fetchImpl: async () => { assert.fail('must not request a quote or sign'); } });
  t.after(() => service.close());
  assert.equal((await service.payInvoice({ sessionId: 'other', invoiceId: invoice.id })).status, 'unknown');
  assert.equal((await service.payInvoice({ sessionId: 'original', invoiceId: invoice.id })).status, 'unknown');
  assert.equal((await service.recoverPayment({ sessionId: 'original', paymentId: operation.id })).status, 'unknown');
  assert.equal(service.getBudget('original').reservedMicros, 1000);
  assert.equal(f.settles(), 0);
});

test('another invoice transaction cannot verify the original authorization nonce', async t => {
  const f = await merchantFixture(t);
  let firstHash;
  const service = createPaymentService({ env: f.env, dbPath: ':memory:', rpcClient: f.rpc, fetchImpl: async (url, options) => {
    const response = await fetch(url, options);
    const encoded = response.headers.get('PAYMENT-RESPONSE');
    if (!encoded) return response;
    const receipt = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    firstHash ||= receipt.transaction;
    receipt.transaction = firstHash; // Model a server that reuses another operation's receipt.
    const headers = new Headers(response.headers);
    headers.set('PAYMENT-RESPONSE', Buffer.from(JSON.stringify(receipt)).toString('base64'));
    return new Response(await response.text(), { status: response.status, headers });
  } });
  t.after(() => service.close());
  const invoices = await Promise.all([1, 2].map(n => service.createInvoice({ title: `证据 ${n}`, amountMicros: 1000 })));
  const one = await service.payInvoice({ sessionId: 'proof', invoiceId: invoices[0].id });
  const two = await service.payInvoice({ sessionId: 'proof', invoiceId: invoices[1].id });
  assert.equal((await service.verifyPayment(one.id)).verified, true);
  const conflict = await service.verifyPayment(two.id);
  assert.equal(conflict.verified, false);
  assert.match(conflict.error, /无法确认原交易/);
  assert.equal(conflict.deliveryConfirmed, false);
});

test('ordinary transfer without test ETH fails before signing and releases reservation', async () => {
  const f = rpcFixture({ eth: 0n });
  const service = createPaymentService({ env: baseEnv, dbPath: ':memory:', rpcClient: f.rpc, walletClient: f.wallet });
  try {
    const payment = await service.transfer({ sessionId: 's', to: RECEIVER, amountMicros: 5000, operationId: 'op-no-gas' });
    assert.equal(payment.status, 'failed');
    assert.match(payment.error, /测试 ETH/);
    assert.equal(f.signed(), 0);
    assert.equal(f.sent.length, 0);
    assert.equal(service.getBudget('s').reservedMicros, 0);
  } finally { service.close(); }
});

test('ordinary transfer persists raw tx, serializes nonce and recovers only the same tx', async t => {
  const f = rpcFixture({ unknownFirst: true });
  const dir = mkdtempSync(join(tmpdir(), 'agent-transfer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'payments.sqlite');
  let service = createPaymentService({ env: baseEnv, dbPath, rpcClient: f.rpc, walletClient: f.wallet });
  const unknown = await service.transfer({ sessionId: 's', to: RECEIVER, amountMicros: 5000, operationId: 'op-transfer' });
  assert.equal(unknown.status, 'unknown');
  assert.equal(service.getBudget('s').reservedMicros, 5000);
  await assert.rejects(service.transfer({ sessionId: 'other', to: RECEIVER, amountMicros: 5000, operationId: 'op-next' }), { code: 'PAYER_NONCE_BUSY' });
  assert.equal(service.getBudget('other').reservedMicros, 0);
  service.close();
  service = createPaymentService({ env: baseEnv, dbPath, rpcClient: f.rpc, walletClient: f.wallet });
  t.after(() => service.close());
  service.revoke('s');
  const payment = await service.recoverPayment({ sessionId: 's', paymentId: unknown.id });
  assert.equal(payment.status, 'settled');
  assert.equal(payment.verified, true);
  assert.equal(f.signed(), 1);
  assert.equal(f.prepared(), 1);
  assert.deepEqual(f.sent, [RAW, RAW]);
  assert.equal(service.getBudget('s').spentMicros, 5000);
  const publicText = JSON.stringify(service.listPayments());
  assert.equal(publicText.includes(RAW), false);
  assert.equal(publicText.includes(KEY), false);
});

test('wallet balance read and invoice catalog never authorize spending', async () => {
  const f = rpcFixture();
  const service = createPaymentService({ env: baseEnv, dbPath: ':memory:', rpcClient: f.rpc, walletClient: f.wallet });
  try {
    const balances = await service.getWallets();
    assert.equal(balances.wallets.length, 2);
    assert.equal(balances.wallets[0].balanceMicros, '1000000');
    assert.ok(service.listServices().length >= 2);
    assert.equal(service.listPayments().length, 0);
    assert.equal(f.signed(), 0);
  } finally { service.close(); }
});

for (const fault of ['missing-data','missing-receipt','tampered-data']) {
  test(`signed invoice delivery rejects ${fault} without paying twice`, async t => {
    const f=await merchantFixture(t);
    const service=createPaymentService({env:f.env,dbPath:':memory:',rpcClient:f.rpc,fetchImpl:async(url,options)=>{
      const response=await fetch(url,options);
      if(!options?.headers?.['PAYMENT-SIGNATURE'] || !response.ok)return response;
      const body=await response.json(), headers=new Headers(response.headers);
      if(fault==='missing-data')delete body.data;
      if(fault==='tampered-data')body.data.description='altered after signing';
      if(fault==='missing-receipt'){
        const settlement=JSON.parse(Buffer.from(headers.get('PAYMENT-RESPONSE'),'base64').toString('utf8'));
        delete settlement.extensions['offer-receipt'];
        headers.set('PAYMENT-RESPONSE',Buffer.from(JSON.stringify(settlement)).toString('base64'));
      }
      return new Response(JSON.stringify(body),{status:response.status,headers});
    }});
    t.after(()=>service.close());
    const invoice=await service.createInvoice({title:'double evidence',amountMicros:1234});
    const paid=await service.payInvoice({sessionId:'s',invoiceId:invoice.id});
    assert.equal(paid.status,'settled');assert.equal(paid.deliveryConfirmed,false);assert.equal(paid.dispute,true);
    assert.equal(service.getBudget('s').spentMicros,1234);
    const verified=await service.verifyPayment(paid.id);
    assert.equal(verified.verified,true);assert.equal(verified.dispute,true,'Transfer cannot substitute delivery proof');
    await service.payInvoice({sessionId:'s',invoiceId:invoice.id});
    assert.equal(f.settles(),1);
  });
}

for (const outcome of ['unknown','expired_unpaid','settled']) {
  test(`finalized original-authorization reconciliation: ${outcome}`, async t=>{
    const f=await merchantFixture(t);
    let original, submitted=0;
    const service=createPaymentService({env:f.env,dbPath:':memory:',rpcClient:f.rpc,
      fetchImpl:async(url,options)=>{
        const response=await fetch(url,options);
        if(options?.headers?.['PAYMENT-SIGNATURE']){submitted++;await response.text();throw new Error('drop');}
        return response;
      },
      finalityProbe:async input=>{
        original=input.authorization;
        return {outcome,transactionHash:HASH,transfer:{verified:true,logIndex:1}};
      },
    });
    t.after(()=>service.close());
    const invoice=await service.createInvoice({title:'recover',amountMicros:1234});
    const pending=await service.payInvoice({sessionId:'s',invoiceId:invoice.id});
    assert.equal(pending.status,'unknown');
    const result=await service.reconcilePayment(pending.id);
    assert.equal(original.amountMicros,1234);assert.equal(original.payer,PAYER);assert.equal(original.payTo,RECEIVER);
    assert.match(original.nonce,/^0x[0-9a-f]{64}$/i);assert.ok(original.validBefore>0);
    assert.equal(submitted,1,'read-only reconciliation never resends payment');
    assert.equal(result.status,{unknown:'unknown',expired_unpaid:'failed',settled:'settled'}[outcome]);
    assert.equal(service.getBudget('s').reservedMicros,outcome==='unknown'?1234:0);
    assert.equal(service.getBudget('s').spentMicros,outcome==='settled'?1234:0);
    if(outcome==='settled')assert.equal(result.deliveryConfirmed,false,'chain evidence alone cannot confirm data delivery');
  });
}
