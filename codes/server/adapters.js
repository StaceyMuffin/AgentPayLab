import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import OpenAI from 'openai';
import { toResponseInputItems } from 'openai/lib/responses/ResponseInputItems';
import { x402Client, x402HTTPClient } from '@x402/fetch';
import { appendPaymentIdentifierToExtensions, PAYMENT_IDENTIFIER } from '@x402/extensions/payment-identifier';
import { keccak256, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DeterministicExactEvmScheme } from './deterministic-scheme.js';
import { checkDelivery, DELIVERY_SCHEMA, validDeliveredData } from './delivery-receipt.js';

export const LIVE_NETWORK = 'eip155:84532';
// Circle's Base Sepolia test USDC; never substitute mainnet USDC.
export const TEST_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const PRICE_MICROS = 1000;
const SUPPORTED_ASSETS = ['BTC', 'ETH', 'SOL'];
const DEFAULT_BAILIAN_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

/**
 * Deterministic EIP-3009 nonce for one logical payment. Retrying the same
 * (task, payment) pair reuses the exact authorization; a naive retry with a new
 * paymentId gets a new nonce, which preserves the baseline's duplicate-payment
 * behaviour.
 */
export function deterministicNonce(taskId, paymentId) {
  return keccak256(toHex(JSON.stringify([taskId, paymentId])));
}

function paymentExtensionId(taskId, logicalId, paymentId) {
  return `pay_${createHash('sha256').update(`${taskId}\0${logicalId}\0${paymentId}`).digest('hex').slice(0, 32)}`;
}

/**
 * Rebuild the authorization coordinates without reading the local database.
 * The nonce is deterministic, so a crash before persisting headers does not
 * prevent an on-chain authorization-state probe.
 */
export function deriveAuthorization({ taskId, logicalId, paymentId, env = process.env }) {
  return {
    paymentId: paymentExtensionId(taskId, logicalId, paymentId),
    nonce: deterministicNonce(taskId, paymentId),
    payer: privateKeyToAccount(env.X402_PRIVATE_KEY).address,
    state: 'derived',
  };
}

/** Recover the nonce from a persisted PAYMENT-SIGNATURE header (legacy rows). */
function authorizationFromHeaders(headers) {
  try {
    const encoded = headers?.['PAYMENT-SIGNATURE'] ?? headers?.['payment-signature'];
    if (!encoded) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    return payload?.payload?.authorization ?? payload?.authorization ?? null;
  } catch { return null; }
}
const nonceFromHeaders = headers => authorizationFromHeaders(headers)?.nonce ?? null;

function bailianConfig(env = process.env) {
  const missing = [];
  if (!env.DASHSCOPE_API_KEY?.trim()) missing.push('DASHSCOPE_API_KEY');
  let baseURL = null;
  try {
    const url = new URL(env.DASHSCOPE_BASE_URL || DEFAULT_BAILIAN_URL);
    const officialHost = /^dashscope(?:-[a-z0-9]+)?\.aliyuncs\.com$/.test(url.hostname)
      || /^[a-z0-9-]+\.[a-z0-9-]+\.maas\.aliyuncs\.com$/.test(url.hostname);
    if (url.protocol !== 'https:' || !officialHost || url.port || url.username || url.password || url.search || url.hash || !/^\/compatible-mode\/v1\/?$/.test(url.pathname)) throw new Error();
    baseURL = url.href.replace(/\/$/, '');
  } catch { missing.push('有效的 DASHSCOPE_BASE_URL（百炼官方 HTTPS 兼容接口地址）'); }
  return { configured: !missing.length, missing, baseURL, model: env.DASHSCOPE_MODEL?.trim() || 'qwen-plus' };
}

function liveConfig(env = process.env) {
  const missing = [];
  if (env.X402_ENABLED !== 'true') missing.push('X402_ENABLED=true');
  if (!/^0x[0-9a-fA-F]{64}$/.test(env.X402_PRIVATE_KEY || '')) missing.push('X402_PRIVATE_KEY');
  else {
    try { privateKeyToAccount(env.X402_PRIVATE_KEY); } catch { missing.push('有效的 X402_PRIVATE_KEY'); }
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(env.X402_PAY_TO || '')) missing.push('X402_PAY_TO');
  let url;
  try {
    url = new URL(env.X402_MERCHANT_URL || 'http://127.0.0.1:4022');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error();
  } catch { missing.push('有效的 X402_MERCHANT_URL（本地 HTTP 或远程 HTTPS）'); }
  return { configured: !missing.length, missing, url, payTo: env.X402_PAY_TO, key: env.X402_PRIVATE_KEY };
}

export function getAdapterStatus(env = process.env) {
  const live = liveConfig(env);
  const bailian = bailianConfig(env);
  const hasKey = Boolean(env.OPENAI_API_KEY?.trim());
  return {
    bailian: {
      configured: bailian.configured, verified: false, model: bailian.model, baseURL: bailian.baseURL,
      reason: bailian.configured
        ? '百炼已配置，尚未执行模型连通性验证；API Key 须与访问地址的地域一致。'
        : `尚需配置：${bailian.missing.join('、')}。API Key 须与访问地址的地域一致。`,
    },
    openai: {
      configured: hasKey, verified: false, model: env.OPENAI_MODEL || 'gpt-4.1-mini',
      reason: hasKey ? '已配置；尚未执行模型连通性验证。' : '在本地 .env 中设置 OPENAI_API_KEY 后可用。',
    },
    x402: {
      configured: live.configured, verified: false, network: LIVE_NETWORK,
      reason: live.configured ? '已配置；需启动付费数据服务并为测试钱包领取测试 USDC，尚未验证链上交易。' : `尚需配置：${live.missing.join('、')}。`,
    },
  };
}

async function meterModelCall(invoke, call, onModelUsage) {
  onModelUsage({ ...call, status: 'pending' });
  let response;
  try {
    response = await invoke();
  } catch (error) {
    onModelUsage({ ...call, status: 'provider_error' });
    throw error;
  }
  onModelUsage({
    ...call, status: 'received', responseId: response?.id,
    responseModel: response?.model, usage: response?.usage,
  });
  return response;
}

export function createOpenAIAgent({ client, model = process.env.OPENAI_MODEL || 'gpt-4.1-mini', maxRounds = 6 } = {}) {
  return async function agent({ prompt, assets, getMarketData, onEvent = () => {}, onModelUsage = () => {} }) {
    if (!client && !process.env.OPENAI_API_KEY) throw new Error('尚未配置 OPENAI_API_KEY，不能执行真实模型任务。');
    const api = client || new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: 45_000 });
    const allowed = [...new Set(assets)].filter(a => SUPPORTED_ASSETS.includes(a));
    if (!allowed.length || allowed.length !== new Set(assets).size) throw new Error('任务资产范围无效。');
    const input = [{ role: 'user', content: prompt }];
    const results = new Map();
    let calls = 0;
    const tools = [{
      type: 'function', name: 'get_market_data', strict: true,
      description: '购买任务允许范围内的一份固定合成市场数据。可信执行器控制支付预算和撤销。已成功读取的资产会复用。',
      parameters: { type: 'object', properties: { asset: { type: 'string', enum: allowed } }, required: ['asset'], additionalProperties: false },
    }];
    for (let round = 0; round < maxRounds; round++) {
      onEvent({ type: 'agent_thinking', message: `LLM 正在规划 / 分析（第 ${round + 1} 轮）`, details: { model } });
      const response = await meterModelCall(() => api.responses.create({
        model, store: false, max_output_tokens: 1800,
        instructions: `你是课程实验中的市场数据分析助手。请依次调用 get_market_data 获取 ${allowed.join('、')} 的数据，再用中文简洁比较。只使用工具返回的数据；数据是固定合成样本，不能称为实时行情或投资建议。工具拒绝、预算不足或撤销时说明缺失数据，不得假装成功。不能修改预算、支付对象或任务范围。`,
        tools, input, parallel_tool_calls: false,
      }), { provider: 'openai', model, round: round + 1 }, onModelUsage);
      // Keeps reasoning/function items in the exact format expected by Responses API.
      input.push(...toResponseInputItems(response.output || []));
      const toolCalls = (response.output || []).filter(item => item.type === 'function_call');
      if (!toolCalls.length) {
        const summary = response.output_text?.trim();
        if (!summary) throw new Error('模型未返回可展示的分析内容。');
        onEvent({ type: 'agent_done', message: 'LLM 已生成分析，付款事实以执行器记录为准。' });
        return { summary, assets: [...results.values()], model };
      }
      for (const call of toolCalls) {
        let output;
        try {
          if (++calls > 9) throw new Error('已达到本次任务的工具调用上限。');
          if (call.name !== 'get_market_data') throw new Error('不允许调用该工具。');
          const args = JSON.parse(call.arguments);
          if (!args || Object.keys(args).length !== 1 || !allowed.includes(args.asset)) throw new Error('工具参数超出任务授权范围。');
          onEvent({ type: 'tool_call', message: `LLM 调用 get_market_data(${args.asset})`, details: { asset: args.asset, callId: call.call_id } });
          const result = results.has(args.asset) ? results.get(args.asset) : await getMarketData(args.asset);
          const data = result?.data || result;
          if (!data || data.symbol !== args.asset) throw new Error('工具没有返回该资产的有效数据。');
          results.set(args.asset, data);
          output = { ok: true, data };
          onEvent({ type: 'tool_result', message: `${args.asset} 数据已返回 LLM`, details: { asset: args.asset } });
        } catch (error) {
          output = { ok: false, error: error.message || '工具执行失败。' };
        }
        input.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(output) });
      }
    }
    throw new Error('模型达到最大规划轮数，任务已停止；已发生的支付仍保留在账本中。');
  };
}

export const runOpenAIAgent = options => createOpenAIAgent()(options);

/** Alibaba Cloud Bailian uses the OpenAI-compatible Chat Completions endpoint. */
export function createBailianAgent({ client, env = process.env, model, maxRounds = 6 } = {}) {
  return async function agent({ prompt, assets, getMarketData, onEvent = () => {}, onModelUsage = () => {} }) {
    const config = bailianConfig(env);
    if (!client && !config.configured) throw new Error(`百炼模型尚未配置：${config.missing.join('、')}。`);
    const selectedModel = model || config.model;
    const api = client || new OpenAI({ apiKey: env.DASHSCOPE_API_KEY, baseURL: config.baseURL, maxRetries: 0, timeout: 45_000 });
    const allowed = [...new Set(assets)].filter(asset => SUPPORTED_ASSETS.includes(asset));
    if (!allowed.length || allowed.length !== new Set(assets).size) throw new Error('任务资产范围无效。');
    const messages = [
      { role: 'system', content: `你是课程实验中的市场数据分析助手。请依次调用 get_market_data 获取 ${allowed.join('、')} 的数据，再用中文简洁比较。只使用工具返回的数据；数据是固定合成样本，不能称为实时行情或投资建议。工具拒绝、预算不足或撤销时说明缺失数据，不得假装成功。不能修改预算、支付对象或任务范围。` },
      { role: 'user', content: prompt },
    ];
    const tools = [{ type: 'function', function: {
      name: 'get_market_data',
      description: '购买任务授权资产的一份固定合成市场数据。可信执行器控制预算与撤销；已成功读取的资产会复用。',
      parameters: { type: 'object', properties: { asset: { type: 'string', enum: allowed } }, required: ['asset'], additionalProperties: false },
    } }];
    const results = new Map();
    let calls = 0;
    const rounds = Math.min(6, Math.max(1, Number(maxRounds) || 6));
    for (let round = 0; round < rounds; round++) {
      onEvent({ type: 'agent_thinking', message: `百炼千问正在规划 / 分析（第 ${round + 1} 轮）`, details: { provider: 'bailian', model: selectedModel } });
      let response;
      try {
        response = await meterModelCall(() => api.chat.completions.create({
          model: selectedModel, messages, tools, tool_choice: 'auto',
          parallel_tool_calls: false, enable_thinking: false, max_tokens: 1800,
        }), { provider: 'bailian', model: selectedModel, round: round + 1 }, onModelUsage);
      } catch (error) {
        // Provider error strings can contain request details; return actionable
        // configuration guidance without echoing credentials or request headers.
        const message = [401, 403].includes(error.status)
          ? '百炼鉴权失败：请检查 API Key、业务空间权限与访问地址地域是否一致。'
          : error.status === 404
            ? '百炼模型或接口不存在：请检查 DASHSCOPE_MODEL 与 DASHSCOPE_BASE_URL。'
            : error.status === 429
              ? '百炼请求受到频率或额度限制，请稍后重试并检查账户额度。'
              : '百炼模型请求失败，请检查网络与本地配置后重试。';
        throw Object.assign(new Error(message), { code: 'BAILIAN_REQUEST_FAILED' });
      }
      const message = response.choices?.[0]?.message;
      if (!message || message.role !== 'assistant') throw new Error('百炼返回了无效的模型响应。');
      // Preserve the full assistant message, including tool_calls, before results.
      messages.push(message);
      const toolCalls = message.tool_calls || [];
      if (!toolCalls.length) {
        const summary = typeof message.content === 'string' ? message.content.trim() : '';
        if (!summary) throw new Error('百炼未返回可展示的分析内容。');
        onEvent({ type: 'agent_done', message: '百炼千问已生成分析，付款事实以执行器记录为准。' });
        return { summary, assets: [...results.values()], model: selectedModel, provider: 'bailian' };
      }
      if (calls + toolCalls.length > 9) throw new Error('百炼达到本次任务的工具调用上限，已停止；已发生的支付仍保留在账本中。');
      for (const call of toolCalls) {
        calls++;
        if (!call.id) throw new Error('百炼工具调用缺少调用标识。');
        let output;
        try {
          if (call.type !== 'function' || call.function?.name !== 'get_market_data') throw new Error('不允许调用该工具。');
          const args = JSON.parse(call.function.arguments);
          if (!args || Array.isArray(args) || Object.keys(args).length !== 1 || !allowed.includes(args.asset)) throw new Error('工具参数超出任务授权范围。');
          onEvent({ type: 'tool_call', message: `百炼调用 get_market_data(${args.asset})`, details: { asset: args.asset, callId: call.id } });
          const result = results.has(args.asset) ? results.get(args.asset) : await getMarketData(args.asset);
          const data = result?.data || result;
          if (!data || data.symbol !== args.asset) throw new Error('工具没有返回该资产的有效数据。');
          results.set(args.asset, data);
          output = { ok: true, data };
          onEvent({ type: 'tool_result', message: `${args.asset} 数据已返回百炼千问`, details: { asset: args.asset } });
        } catch (error) { output = { ok: false, error: error.message || '工具执行失败。' }; }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) });
      }
    }
    throw new Error('百炼达到最大规划轮数，任务已停止；已发生的支付仍保留在账本中。');
  };
}

export const runBailianAgent = options => createBailianAgent()(options);

function unknownPayment(paymentId, message = '支付响应缺失或结算未确认。已保留原授权与预算预留，请先对账，不能重新签名付款。') {
  return Object.assign(new Error(message), { code: 'PAYMENT_OUTCOME_UNKNOWN', paymentId, preserveReservation: true });
}

function openAuthorizationDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS authorizations (payment_id TEXT PRIMARY KEY, binding TEXT NOT NULL, headers TEXT, state TEXT NOT NULL, result TEXT, updated_at TEXT NOT NULL, fault_injected TEXT)');
  // Existing installations retain their original signed authorizations.
  const columns = db.prepare('PRAGMA table_info(authorizations)').all().map(column => column.name);
  if (!columns.includes('fault_injected')) db.exec('ALTER TABLE authorizations ADD COLUMN fault_injected TEXT');
  if (!columns.includes('nonce')) db.exec('ALTER TABLE authorizations ADD COLUMN nonce TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS authorizations_nonce ON authorizations(nonce) WHERE nonce IS NOT NULL');
  if (path !== ':memory:') chmodSync(path, 0o600);
  return db;
}

/**
 * Explicit HTTP handshake using the official SDK. A persisted signed payload is
 * always reused on retry. HTTP redirects are forbidden so authorization headers
 * cannot be forwarded to a different origin. No automatic new payment on 402.
 */
export function createLivePurchaser({ env = process.env, fetchImpl = fetch, dbPath = resolve(env.X402_AUTH_DB || 'data/live-authorizations.sqlite'), timeoutMs = 45_000 } = {}) {
  let db;
  const active = new Map();
  async function purchase(input) {
    const recoveryOnly = input.recoveryOnly === true;
    const emit = (type, message, details) => input.onEvent?.({ type, message, details });
    let submitted = false;
    let priorAuthorization = false;
    let priorStateKnown = false;
    let extensionId;
    try {
    const { taskId, logicalId, paymentId, asset } = input;
    const unit = typeof input.unit === 'string' && input.unit ? input.unit : asset;
    const amountMicros = input.amountMicros ?? PRICE_MICROS;
    if (![taskId, logicalId, paymentId].every(value => typeof value === 'string' && value.length)) throw new Error('实时支付请求参数无效。');
    if (!Number.isSafeInteger(amountMicros) || amountMicros <= 0 || amountMicros > 1_000_000) throw new Error('实时支付金额无效。');
    // Look up the previous operation before checking current configuration. A
    // removed key or disabled adapter does not undo an earlier submission.
    extensionId = `pay_${createHash('sha256').update(`${taskId}\0${logicalId}\0${paymentId}`).digest('hex').slice(0, 32)}`;
    db ||= openAuthorizationDb(dbPath);
    const row = db.prepare('SELECT * FROM authorizations WHERE payment_id=?').get(extensionId);
    priorStateKnown = true;
    priorAuthorization = Boolean(row);
    if (recoveryOnly && !row?.headers) {
      throw unknownPayment(extensionId, '恢复请求未找到原支付授权；不创建新签名，保留预算预留等待核对。');
    }
    if (!SUPPORTED_ASSETS.includes(asset)) throw new Error('实时支付请求参数无效。');
    if (input.fault !== undefined && !['lost_response', 'timeout_after_payment'].includes(input.fault)) throw new Error('不支持的 HTTP 故障类型。');
    const config = liveConfig(env);
    if (!config.configured) throw new Error(`x402 测试网接入未配置：${config.missing.join('、')}`);
    const path = typeof input.resourcePath === 'string' && input.resourcePath ? input.resourcePath : `market-data/${asset}`;
    if (!/^market-data\/[A-Za-z0-9/_.:-]+$/.test(path) || path.includes('..')) throw new Error('实时支付资源路径无效。');
    const url = new URL(path, `${config.url.href.replace(/\/$/, '')}/`).href;
    if (new URL(url).origin !== new URL(config.url.href).origin) throw new Error('实时支付资源不得指向其他来源。');
    const signer = privateKeyToAccount(config.key);
    const receiptSigner = env.X402_RECEIPT_SIGNER || config.payTo;
    if (!/^0x[0-9a-f]{40}$/i.test(receiptSigner)) throw new Error('商户收据签名地址配置无效。');
    const storedNonce = row?.nonce || (row?.headers ? nonceFromHeaders(JSON.parse(row.headers)) : null);
    const nonce = storedNonce || deterministicNonce(taskId, paymentId);
    const binding = JSON.stringify({ taskId, logicalId, asset, unit, url, payer: signer.address.toLowerCase(), payTo: config.payTo.toLowerCase(), amount: amountMicros, network: LIVE_NETWORK });
    if (row && row.binding !== binding) throw new Error('支付标识已绑定其他请求，拒绝复用。');
    if (row?.state === 'completed') {
      const result = JSON.parse(row.result);
      if (result.deliveryEvidence?.verified && result.deliveryEvidence.signer?.toLowerCase() === receiptSigner.toLowerCase()) {
        emit('x402_cached_result', '读取已持久化的 x402 付款结果，没有发送新请求或付款。', { paymentId: extensionId, transactionHash: result.transactionHash, network: LIVE_NETWORK });
        return result;
      }
    }
    const sdk = new x402Client().register(LIVE_NETWORK, new DeterministicExactEvmScheme(signer, nonce));
    const httpClient = new x402HTTPClient(sdk);
    let headers = row?.headers ? JSON.parse(row.headers) : null;
    const request = options => fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...options });
    if (!headers) {
      const challenge = await request({ method: 'GET', headers: { Accept: 'application/json' } });
      if (challenge.status !== 402) throw new Error(`数据服务未返回 HTTP 402（收到 ${challenge.status}）；尚未创建支付授权。`);
      emit('x402_challenge', '付费 API 返回真实 HTTP 402，开始校验付款要求。', { paymentId: extensionId, httpStatus: 402, resource: url });
      const required = httpClient.getPaymentRequiredResponse(name => challenge.headers.get(name));
      if (required.x402Version !== 2 || !required.extensions?.[PAYMENT_IDENTIFIER]) throw new Error('服务端必须支持 x402 v2 与 payment-identifier 扩展。');
      if (required.resource?.url !== url) throw new Error('支付报价资源地址与请求不一致。');
      const offeredSigner = required.extensions?.[DELIVERY_SCHEMA]?.info?.signer;
      if (typeof offeredSigner !== 'string' || offeredSigner.toLowerCase() !== receiptSigner.toLowerCase())
        throw new Error('商户报价未声明已配置的交付收据签名地址。');
      sdk.onBeforePaymentCreation(async ({ selectedRequirements, paymentRequired }) => {
        const r = selectedRequirements;
        if (r.scheme !== 'exact' || r.network !== LIVE_NETWORK || r.amount !== String(amountMicros) || r.asset?.toLowerCase() !== TEST_USDC.toLowerCase() || r.payTo?.toLowerCase() !== config.payTo.toLowerCase()) {
          return { abort: true, reason: '报价超出已批准的网络、收款人、币种或单次金额。' };
        }
        appendPaymentIdentifierToExtensions(paymentRequired.extensions, extensionId);
        emit('x402_quote_validated', 'x402 报价符合任务批准的测试网络、收款人、币种和金额。', { paymentId: extensionId, network: LIVE_NETWORK, token: TEST_USDC, payTo: config.payTo, amountMicros, unit });
      });
      const payload = await sdk.createPaymentPayload(required);
      headers = httpClient.encodePaymentSignatureHeader(payload);
      db.prepare('INSERT INTO authorizations(payment_id,binding,headers,state,updated_at,nonce) VALUES(?,?,?,?,?,?)')
        .run(extensionId, binding, JSON.stringify(headers), 'signed', new Date().toISOString(), nonce);
      emit('x402_authorization_saved', 'EVM 支付授权已签名并持久化；重试将复用原授权。', { paymentId: extensionId, payer: signer.address, nonce, signatureHash: createHash('sha256').update(JSON.stringify(headers)).digest('hex') });
    } else {
      emit('x402_authorization_reused', '复用原有支付授权，没有生成新签名。', { paymentId: extensionId, nonce, signatureHash: createHash('sha256').update(JSON.stringify(headers)).digest('hex'), authorizationState: row.state, recoveryOnly });
    }
    // Persist before send. A crash after this write remains ambiguous and retains the signature.
    db.prepare('UPDATE authorizations SET state=?,updated_at=? WHERE payment_id=?').run('submitted', new Date().toISOString(), extensionId);
    submitted = true;
    emit('x402_submitted', '携带原支付授权请求付费 API，等待 facilitator 结算与数据响应。', { paymentId: extensionId, network: LIVE_NETWORK, recoveryOnly });
    let response;
    try { response = await request({ method: 'GET', headers: { ...headers, Accept: 'application/json' } }); }
    catch { throw Object.assign(unknownPayment(extensionId), { deliveryEvidence: {
      verified:false, dataValid:false, receiptValid:false, bindingValid:false, reason:'response_unavailable',
    }, retryOriginal:true }); }
    let receipt;
    try { receipt = httpClient.getPaymentSettleResponse(name => response.headers.get(name)); }
    catch { /* transport returned without a usable settlement header */ }
    if (!receipt?.success || receipt.network !== LIVE_NETWORK || !/^0x[0-9a-fA-F]{64}$/.test(receipt.transaction || '') || (receipt.amount !== undefined && receipt.amount !== String(amountMicros))) {
      let data;
      try { if (response.ok) data = (await response.json())?.data; } catch { /* malformed body */ }
      throw Object.assign(unknownPayment(extensionId, '缺少可核验的结算回执；保留原授权，等待恢复或对账。'), {
        deliveryEvidence: { verified:false, dataValid:validDeliveredData(data, unit, input.snapshotId),
          receiptValid:false, bindingValid:false, reason:'invalid_or_missing_settlement' },
        retryOriginal: !response.ok,
      });
    }
    if (input.fault && response.ok) {
      // The official merchant has already completed its HTTP settlement path.
      // Discard this response before the buyer accepts the receipt/data. Persist
      // the fault first so a restart cannot inject it into the recovery again.
      const injected = db.prepare('UPDATE authorizations SET fault_injected=?,updated_at=? WHERE payment_id=? AND fault_injected IS NULL')
        .run(input.fault, new Date().toISOString(), extensionId);
      if (injected.changes) {
        try { await response.body?.cancel(); } catch { /* Response remains discarded. */ }
        const timeout = input.fault === 'timeout_after_payment';
        emit('x402_response_discarded', timeout ? '在真实 HTTP 响应边界注入受控超时，客户端未确认付款与数据；这不是链上延迟测量。' : '在真实 HTTP 响应边界丢弃结算后的响应，客户端未确认付款与数据。', { paymentId: extensionId, fault: input.fault, boundary: 'after_settlement_response_before_acceptance', injected: true });
        throw Object.assign(unknownPayment(extensionId, timeout ? '已注入结算后响应超时；保留原授权和预算预留，可恢复原请求。' : '已注入结算后响应丢失；保留原授权和预算预留，可恢复原请求。'), { injectedFault: input.fault });
      }
    }
    let body;
    try { if (response.ok) body = await response.json(); } catch { /* unavailable data is a delivery dispute */ }
    const deliveryEvidence = await checkDelivery({
      body, settlement: receipt, signer: receiptSigner, unit, snapshotId: input.snapshotId,
      binding: { paymentId: extensionId, transaction: receipt.transaction, resourceUrl: url,
        payer: signer.address, payTo: config.payTo, amountMicros, asset: TEST_USDC, network: LIVE_NETWORK },
    });
    if (!deliveryEvidence.verified) {
      emit('x402_delivery_disputed', '数据或商户签名收据缺失或不匹配，已暂停交付确认。', {
        logicalId, paymentId: extensionId, transactionHash: receipt.transaction, evidence: deliveryEvidence,
      });
      throw Object.assign(unknownPayment(extensionId, '交付证据不齐或不匹配；请核查原付款和数据，不能重新付款。'), {
        deliveryEvidence, transactionHash: receipt.transaction,
      });
    }
    const result = { data: body.data, transactionHash: receipt.transaction, amountMicros, network: LIVE_NETWORK, receipt, paymentId: extensionId, nonce, deliveryEvidence };
    db.prepare('UPDATE authorizations SET state=?,result=?,updated_at=? WHERE payment_id=?').run('completed', JSON.stringify(result), new Date().toISOString(), extensionId);
    emit('x402_settlement_received', '已收到 x402 结算回执与数据，链上真实性须由独立 RPC 核验。', { paymentId: extensionId, network: LIVE_NETWORK, transactionHash: receipt.transaction, amountMicros, nonce, merchantReplay: response.headers.get('X-AgentPay-Replayed') === 'true' });
    return result;
    } catch (error) {
      // Absence must be established from storage, not inferred from a failure
      // to open it. Recheck so another writer's saved authorization is retained.
      let absenceConfirmed = false;
      if (!recoveryOnly && priorStateKnown && !priorAuthorization && !submitted) {
        try { absenceConfirmed = !db.prepare('SELECT 1 FROM authorizations WHERE payment_id=?').get(extensionId); } catch { /* unknown */ }
      }
      if (absenceConfirmed) {
        error.code = 'PAYMENT_NOT_SUBMITTED';
        error.preserveReservation = false;
      } else {
        error.code = 'PAYMENT_OUTCOME_UNKNOWN';
        error.paymentId = extensionId;
        error.preserveReservation = true;
      }
      throw error;
    }
  }
  const run = input => {
    const key = `${input.taskId}\0${input.logicalId}\0${input.paymentId}\0${input.asset}`;
    if (active.has(key)) return active.get(key);
    const p = purchase(input).finally(() => active.delete(key));
    active.set(key, p);
    return p;
  };
  run.close = () => { db?.close(); db = null; };
  return run;
}

/**
 * Read the persisted authorization for a logical payment so the chain adapter
 * can probe `authorizationState`. Never signs, sends, or creates the database.
 */
export function lookupAuthorization({ taskId, logicalId, paymentId, env = process.env, dbPath = resolve(env.X402_AUTH_DB || 'data/live-authorizations.sqlite') } = {}) {
  const extensionId = paymentExtensionId(taskId, logicalId, paymentId);
  if (!existsSync(dbPath)) throw Object.assign(new Error('尚未找到已持久化的支付授权。'), { code: 'AUTHORIZATION_NOT_FOUND' });
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare('SELECT * FROM authorizations WHERE payment_id=?').get(extensionId);
    if (!row) throw Object.assign(new Error('尚未找到已持久化的支付授权。'), { code: 'AUTHORIZATION_NOT_FOUND' });
    const original = row.headers ? authorizationFromHeaders(JSON.parse(row.headers)) : null;
    const nonce = row.nonce || original?.nonce;
    if (!nonce) throw Object.assign(new Error('原支付授权缺少 nonce，无法做链上对账。'), { code: 'AUTHORIZATION_INVALID' });
    let binding;
    try { binding = JSON.parse(row.binding); } catch { /* invalid binding is unusable for terminal reconciliation */ }
    let payer = binding?.payer ?? null;
    payer ||= privateKeyToAccount(env.X402_PRIVATE_KEY).address;
    const bound = binding?.taskId === taskId && binding?.logicalId === logicalId && binding?.network === LIVE_NETWORK
      && original?.nonce?.toLowerCase() === nonce.toLowerCase() && original.from?.toLowerCase() === payer.toLowerCase()
      && original.to?.toLowerCase() === binding.payTo?.toLowerCase() && original.value === String(binding.amount)
      && /^\d{1,15}$/.test(original.validBefore ?? '');
    return { paymentId: extensionId, nonce, payer, state: row.state,
      ...(bound ? { validBefore: Number(original.validBefore), payTo: binding.payTo, amountMicros: binding.amount } : {}),
    };
  } finally { db.close(); }
}

let defaultPurchaser;
export const purchaseLiveData = input => (defaultPurchaser ||= createLivePurchaser())(input);
