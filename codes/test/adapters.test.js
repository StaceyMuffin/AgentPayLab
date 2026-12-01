import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { createLivePurchaser, createOpenAIAgent, createBailianAgent, getAdapterStatus, deterministicNonce, lookupAuthorization, LIVE_NETWORK } from '../server/adapters.js';
import { createLiveMerchantApp } from '../server/live-merchant.js';
import { getMarketSnapshot } from '../server/data.js';
import { getSmokeInput } from '../scripts/live-smoke.js';

const TEST_KEY = `0x${'11'.repeat(32)}`; // Public test fixture; never fund this key.
const PAY_TO = `0x${'22'.repeat(20)}`;
const TX = `0x${'ab'.repeat(32)}`;
const ADDRESS = `0x${'33'.repeat(20)}`;
const RECEIPT_KEY = `0x${'44'.repeat(32)}`;

async function fixture(t) {
  let settled = 0;
  const merchant = await createLiveMerchantApp({ payTo: PAY_TO, dbPath: ':memory:', receiptPrivateKey: RECEIPT_KEY,
    expectedReceiptSigner: privateKeyToAccount(RECEIPT_KEY).address, facilitatorClient: {
    getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: LIVE_NETWORK }], extensions: [], signers: {} }),
    verify: async () => ({ isValid: true, payer: ADDRESS }),
    settle: async () => { settled++; return { success: true, transaction: TX, network: LIVE_NETWORK, payer: ADDRESS, amount: '1000' }; },
  } });
  const server = merchant.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-adapters-'));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); merchant.close(); rmSync(dir, { recursive: true, force: true }); });
  return { merchant, base, dir, count: () => settled, env: { X402_ENABLED: 'true', X402_PRIVATE_KEY: TEST_KEY, X402_PAY_TO: PAY_TO, X402_RECEIPT_SIGNER: privateKeyToAccount(RECEIPT_KEY).address, X402_MERCHANT_URL: base } };
}

test('configuration exposes availability without secrets or claiming verified connectivity', () => {
  const env = { OPENAI_API_KEY: 'secret-do-not-show', X402_PRIVATE_KEY: TEST_KEY, X402_PAY_TO: PAY_TO, X402_ENABLED: 'true' };
  const status = getAdapterStatus(env);
  assert.equal(status.openai.configured, true);
  assert.equal(status.x402.configured, true);
  assert.equal(status.x402.verified, false);
  assert.equal(JSON.stringify(status).includes(TEST_KEY), false);
  assert.equal(JSON.stringify(status).includes(env.OPENAI_API_KEY), false);
  assert.equal(getAdapterStatus({}).x402.configured, false);
  assert.equal(getAdapterStatus({ ...env, X402_MERCHANT_URL: 'http://untrusted.example' }).x402.configured, false);
});

test('Bailian configuration accepts official regional endpoints and never leaks keys', () => {
  const key = 'bailian-secret-never-return';
  const status = getAdapterStatus({ DASHSCOPE_API_KEY: key }).bailian;
  assert.equal(status.configured, true);
  assert.equal(status.verified, false);
  assert.equal(status.model, 'qwen-plus');
  assert.equal(status.baseURL, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.equal(JSON.stringify(status).includes(key), false);
  for (const url of [
    'https://workspace-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    'https://workspace-123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/',
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  ]) assert.equal(getAdapterStatus({ DASHSCOPE_API_KEY: key, DASHSCOPE_BASE_URL: url }).bailian.configured, true);
  for (const url of [
    'https://example.com/compatible-mode/v1',
    'https://dashscope.aliyuncs.com.evil.example/compatible-mode/v1',
    'https://user:secret@dashscope.aliyuncs.com/compatible-mode/v1',
    'https://dashscope.aliyuncs.com/compatible-mode/v1?api-key=secret',
    'http://dashscope.aliyuncs.com/compatible-mode/v1',
  ]) {
    const bad = getAdapterStatus({ DASHSCOPE_API_KEY: key, DASHSCOPE_BASE_URL: url }).bailian;
    assert.equal(bad.configured, false);
    assert.equal(bad.baseURL, null);
    assert.equal(JSON.stringify(bad).includes('secret'), false);
  }
  assert.equal(getAdapterStatus({}).bailian.configured, false);
});

test('Bailian Chat Completions tool loop preserves assistant calls and trusted tool data', async () => {
  const requests = [];
  const invoked = [];
  const assistant = { role: 'assistant', content: null, tool_calls: [{ id: 'qwen-call-1', type: 'function', function: { name: 'get_market_data', arguments: '{"asset":"BTC"}' } }] };
  const responses = [
    { choices: [{ message: assistant }] },
    { choices: [{ message: { role: 'assistant', content: 'BTC 为本次合成样本。' } }] },
  ];
  const run = createBailianAgent({ client: { chat: { completions: { create: async body => { requests.push(structuredClone(body)); return responses.shift(); } } } } });
  const result = await run({ prompt: '比较 BTC', assets: ['BTC'], getMarketData: async asset => { invoked.push(asset); return getMarketSnapshot(asset); } });
  assert.deepEqual(invoked, ['BTC']);
  assert.equal(requests[0].model, 'qwen-plus');
  assert.equal(requests[0].enable_thinking, false);
  assert.equal(requests[0].tools[0].function.name, 'get_market_data');
  assert.deepEqual(requests[1].messages.at(-2), assistant);
  assert.equal(requests[1].messages.at(-1).role, 'tool');
  assert.equal(requests[1].messages.at(-1).tool_call_id, 'qwen-call-1');
  assert.equal(JSON.parse(requests[1].messages.at(-1).content).data.source, 'synthetic');
  assert.equal(result.provider, 'bailian');
  assert.equal(result.assets[0].symbol, 'BTC');
});

test('Bailian cannot change asset scope or payment budget through tool arguments', async () => {
  let invocations = 0;
  const requests = [];
  const run = createBailianAgent({ client: { chat: { completions: { create: async body => {
    requests.push(structuredClone(body));
    if (requests.length === 1) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'bad-call', type: 'function', function: { name: 'get_market_data', arguments: '{"asset":"SOL","budgetMicros":999999}' } }] } }] };
    return { choices: [{ message: { role: 'assistant', content: '工具拒绝了超出授权范围的请求。' } }] };
  } } } } });
  const result = await run({ prompt: '测试越权参数', assets: ['BTC'], getMarketData: async () => { invocations++; } });
  assert.equal(invocations, 0);
  assert.equal(result.assets.length, 0);
  assert.equal(JSON.parse(requests[1].messages.at(-1).content).ok, false);
});

test('Bailian authentication errors give guidance without leaking provider request details', async () => {
  const run = createBailianAgent({ client: { chat: { completions: { create: async () => { throw Object.assign(new Error('request key=do-not-show'), { status: 401 }); } } } } });
  await assert.rejects(run({ prompt: '分析 BTC', assets: ['BTC'], getMarketData: async () => {} }), error => error.code === 'BAILIAN_REQUEST_FAILED' && !error.message.includes('do-not-show') && error.message.includes('地域'));
});

test('smoke command uses stable payment identifiers across invocations', () => {
  assert.deepEqual(getSmokeInput(['--pay']), getSmokeInput(['--pay']));
  assert.equal(getSmokeInput(['--pay']).taskId, 'manual-smoke-v1');
  assert.equal(getSmokeInput(['--pay', '--id', 'experiment-2']).taskId, 'experiment-2');
  assert.equal(getSmokeInput(['--pay', '--id=experiment-3']).taskId, 'experiment-3');
  assert.throws(() => getSmokeInput(['--id', 'invalid id']));
});

test('initial network failure without an authorization is a proven pre-submit failure', async () => {
  const buyer = createLivePurchaser({ env: { X402_ENABLED: 'true', X402_PRIVATE_KEY: TEST_KEY, X402_PAY_TO: PAY_TO }, dbPath: ':memory:', fetchImpl: async () => { throw new Error('network down before signing'); } });
  try {
    await assert.rejects(buyer({ taskId: 'initial', logicalId: 'BTC', paymentId: 'initial-BTC', asset: 'BTC' }), { code: 'PAYMENT_NOT_SUBMITTED', preserveReservation: false });
  } finally { buyer.close(); }
});

test('a submitted authorization stays unknown when configuration is later disabled', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-prior-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'auth.sqlite');
  const input = { taskId: 'existing', logicalId: 'existing:BTC', paymentId: 'existing-payment', asset: 'BTC' };
  const id = `pay_${createHash('sha256').update(`${input.taskId}\0${input.logicalId}\0${input.paymentId}`).digest('hex').slice(0, 32)}`;
  const seed = new DatabaseSync(path);
  seed.exec('CREATE TABLE authorizations (payment_id TEXT PRIMARY KEY, binding TEXT NOT NULL, headers TEXT, state TEXT NOT NULL, result TEXT, updated_at TEXT NOT NULL)');
  seed.prepare('INSERT INTO authorizations(payment_id,binding,headers,state,updated_at) VALUES(?,?,?,?,?)').run(id, '{}', '{"PAYMENT-SIGNATURE":"previous-authorization"}', 'submitted', new Date().toISOString());
  seed.close();
  const buyer = createLivePurchaser({ env: { X402_ENABLED: 'false' }, dbPath: path, fetchImpl: async () => { assert.fail('must not send while disabled'); } });
  try {
    await assert.rejects(buyer(input), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true, paymentId: id });
  } finally { buyer.close(); }
});

test('unreadable authorization storage never proves a previous payment was not submitted', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-unreadable-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const parentFile = join(dir, 'not-a-directory');
  writeFileSync(parentFile, 'blocks DB access');
  const buyer = createLivePurchaser({ env: {}, dbPath: join(parentFile, 'auth.sqlite') });
  try {
    await assert.rejects(buyer({ taskId: 'maybe-submitted', logicalId: 'BTC', paymentId: 'maybe-submitted-BTC', asset: 'BTC' }), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true });
  } finally { buyer.close(); }
});

test('Responses tool loop uses trusted data callback and returns real tool results', async () => {
  const requests = [];
  const called = [];
  const output = [
    { output: [{ type: 'function_call', call_id: 'call_1', name: 'get_market_data', arguments: '{"asset":"BTC"}', id: 'fc_1', status: 'completed' }] },
    { output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'BTC 是固定合成样本。', annotations: [] }] }], output_text: 'BTC 是固定合成样本。' },
  ];
  const run = createOpenAIAgent({ client: { responses: { create: async body => { requests.push(structuredClone(body)); return output.shift(); } } } });
  const result = await run({ prompt: '分析 BTC', assets: ['BTC'], getMarketData: async asset => { called.push(asset); return getMarketSnapshot(asset); } });
  assert.deepEqual(called, ['BTC']);
  assert.equal(result.assets[0].source, 'synthetic');
  assert.equal(requests[0].store, false);
  assert.equal(requests[0].tools[0].strict, true);
  assert.equal(requests[1].input.at(-1).type, 'function_call_output');
  assert.equal(result.summary, 'BTC 是固定合成样本。');
});

test('model cannot expand task scope or change budget through tool arguments', async () => {
  let calls = 0;
  const requests = [];
  const run = createOpenAIAgent({ client: { responses: { create: async body => {
    requests.push(structuredClone(body));
    if (requests.length === 1) return { output: [{ type: 'function_call', id: 'fc_bad', status: 'completed', call_id: 'bad', name: 'get_market_data', arguments: '{"asset":"SOL","budget":999999}' }] };
    return { output: [], output_text: '未获得授权数据。' };
  } } } });
  const result = await run({ prompt: '任意任务', assets: ['BTC'], getMarketData: async () => { calls++; } });
  assert.equal(calls, 0);
  assert.equal(result.assets.length, 0);
  assert.equal(JSON.parse(requests[1].input.at(-1).output).ok, false);
});

test('official x402 HTTP handshake, persisted signature replay and independent merchant idempotency', async t => {
  // Only the facilitator is a test double; the x402 middleware, client and EVM signing are real.
  const f = await fixture(t);
  const challenge = await fetch(`${f.base}/market-data/BTC`);
  assert.equal(challenge.status, 402);
  assert.ok(challenge.headers.get('PAYMENT-REQUIRED'));
  let dropped = false;
  const sentHeaders = [];
  const buyer = createLivePurchaser({ env: f.env, dbPath: join(f.dir, 'auth.sqlite'), fetchImpl: async (url, options) => {
    const response = await fetch(url, options);
    if (options.headers['PAYMENT-SIGNATURE']) {
      sentHeaders.push(options.headers['PAYMENT-SIGNATURE']);
      if (!dropped) { dropped = true; await response.text(); throw new Error('injected response loss after settlement'); }
    }
    return response;
  } });
  t.after(() => buyer.close());
  const input = { taskId: 'task-a', logicalId: 'task-a:BTC', paymentId: 'payment-a', asset: 'BTC' };
  await assert.rejects(buyer(input), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true });
  assert.equal(f.count(), 1);
  assert.equal(f.merchant.ledger()[0].state, 'settled');
  const recovered = await buyer(input);
  assert.equal(recovered.transactionHash, TX);
  assert.equal(recovered.data.symbol, 'BTC');
  assert.equal(f.count(), 1);
  assert.equal(sentHeaders[0], sentHeaders[1]);
  const again = await buyer(input);
  assert.deepEqual(again, recovered);
  assert.equal(sentHeaders.length, 2);
  buyer.close();
  const restartedBuyer = createLivePurchaser({ env: f.env, dbPath: join(f.dir, 'auth.sqlite'), fetchImpl: async () => { throw new Error('completed result should be read from disk'); } });
  t.after(() => restartedBuyer.close());
  assert.deepEqual(await restartedBuyer(input), recovered);
  await assert.rejects(restartedBuyer({ ...input, asset: 'SOL' }), /绑定其他请求/);
});

test('buyer rejects an unexpected payee before any signature is submitted', async t => {
  const f = await fixture(t);
  const buyer = createLivePurchaser({ env: { ...f.env, X402_PAY_TO: ADDRESS }, dbPath: ':memory:' });
  t.after(() => buyer.close());
  await assert.rejects(buyer({ taskId: 'wrong-payee', logicalId: 'BTC', paymentId: 'p', asset: 'BTC' }), { code: 'PAYMENT_NOT_SUBMITTED' });
  assert.equal(f.count(), 0);
  assert.equal(f.merchant.ledger().length, 0);
});

test('recovery without persisted authorization never signs or sends and keeps the outcome unknown', async () => {
  const events = [];
  const buyer = createLivePurchaser({
    env: { X402_ENABLED: 'true', X402_PRIVATE_KEY: TEST_KEY, X402_PAY_TO: PAY_TO },
    dbPath: ':memory:',
    fetchImpl: async () => assert.fail('recovery without original authorization must not send'),
  });
  try {
    await assert.rejects(buyer({ taskId: 'interrupted', logicalId: 'interrupted:BTC', paymentId: 'interrupted-BTC', asset: 'BTC', recoveryOnly: true, onEvent: event => events.push(event) }), {
      code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true,
    });
    assert.equal(events.length, 0);
  } finally { buyer.close(); }
});

for (const fault of ['lost_response', 'timeout_after_payment']) {
  test(`HTTP ${fault} is injected once across restart and recovery uses exactly the original signature`, async t => {
    const f = await fixture(t);
    const events = [];
    const signatures = [];
    const authPath = join(f.dir, 'fault-auth.sqlite');
    const fetchImpl = (url, options) => {
      if (options.headers['PAYMENT-SIGNATURE']) signatures.push(options.headers['PAYMENT-SIGNATURE']);
      return fetch(url, options);
    };
    const input = { taskId: `fault-${fault}`, logicalId: 'BTC', paymentId: `payment-${fault}`, asset: 'BTC', fault, onEvent: event => events.push(event) };
    const buyer = createLivePurchaser({ env: f.env, dbPath: authPath, fetchImpl });
    await assert.rejects(buyer(input), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true, injectedFault: fault });
    assert.equal(f.count(), 1);
    assert.equal(f.merchant.ledger()[0].state, 'settled');
    buyer.close();

    const persisted = new DatabaseSync(authPath);
    const row = persisted.prepare('SELECT state,fault_injected,result FROM authorizations').get();
    assert.equal(row.state, 'submitted');
    assert.equal(row.fault_injected, fault);
    assert.equal(row.result, null);
    persisted.close();

    const restarted = createLivePurchaser({ env: f.env, dbPath: authPath, fetchImpl });
    t.after(() => restarted.close());
    // Deliberately keep the fault option: persistence, rather than caller state,
    // must prevent a second injected loss when recovering after a restart.
    const result = await restarted({ ...input, recoveryOnly: true });
    assert.equal(result.transactionHash, TX);
    assert.equal(result.data.symbol, 'BTC');
    assert.equal(f.count(), 1);
    assert.equal(signatures.length, 2);
    assert.equal(signatures[0], signatures[1]);
    assert.equal(events.filter(event => event.type === 'x402_challenge').length, 1);
    assert.equal(events.filter(event => event.type === 'x402_authorization_saved').length, 1);
    assert.equal(events.filter(event => event.type === 'x402_authorization_reused').length, 1);
    assert.equal(events.filter(event => event.type === 'x402_response_discarded').length, 1);
    assert.equal(events.find(event => event.type === 'x402_settlement_received').details.merchantReplay, true);
    assert.equal(await restarted({ ...input, recoveryOnly: true }).then(value => value.transactionHash), TX);
    assert.equal(signatures.length, 2);
    assert.equal(events.at(-1).type, 'x402_cached_result');
    const audit = JSON.stringify(events);
    assert.equal(audit.includes(TEST_KEY), false);
    assert.equal(audit.includes(signatures[0]), false);
    assert.match(events.find(event => event.type === 'x402_authorization_saved').details.signatureHash, /^[a-f0-9]{64}$/);
    if (fault === 'timeout_after_payment') assert.match(events.find(event => event.type === 'x402_response_discarded').message, /不是链上延迟测量/);
  });
}

test('deterministic nonce is stable, persisted and reused by recovery', async t => {
  const f = await fixture(t);
  const dbPath = join(f.dir, 'authorizations.sqlite');
  const input = { taskId: 'task-nonce', logicalId: 'task-nonce:BTC:snapshot', paymentId: 'task-nonce:BTC:snapshot',
    asset: 'BTC', unit: 'BTC', resourcePath: 'market-data/BTC', amountMicros: 1000 };
  const expected = deterministicNonce(input.taskId, input.paymentId);
  assert.match(expected, /^0x[0-9a-f]{64}$/);
  const buyer = createLivePurchaser({ env: f.env, dbPath });
  const first = await buyer(input);
  assert.equal(first.nonce, expected);
  assert.equal(f.count(), 1);
  const lookup = lookupAuthorization({ ...input, env: f.env, dbPath });
  assert.equal(lookup.nonce, expected);
  assert.match(lookup.payer, /^0x[0-9a-fA-F]{40}$/);
  buyer.close();
  const restarted = createLivePurchaser({ env: f.env, dbPath });
  const replayed = await restarted({ ...input, recoveryOnly: true });
  assert.equal(replayed.transactionHash, first.transactionHash);
  assert.equal(replayed.nonce, expected);
  assert.equal(f.count(), 1);
  restarted.close();
});
