import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createBailianAgent } from '../server/adapters.js';
import { createEngine } from '../server/engine.js';
import { createApp } from '../server/index.js';
import { measureNetworkFee } from '../server/fees.js';

const transactionHash = `0x${'ab'.repeat(32)}`;
const payer = `0x${'11'.repeat(20)}`;
const payTo = `0x${'22'.repeat(20)}`;
const feePayer = `0x${'33'.repeat(20)}`;

test('Bailian tool rounds persist measured usage and estimates separately from simulated service fees', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-model-fees-'));
  const dbPath = join(dir, 'lab.sqlite');
  const responses = [
    { id: 'turn-one', usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100, prompt_tokens_details: { cached_tokens: 200 } },
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call', type: 'function', function: { name: 'get_market_data', arguments: '{"asset":"BTC"}' } }] } }] },
    { id: 'turn-two', choices: [{ message: { role: 'assistant', content: '已分析 BTC。' } }] },
  ];
  const agentRunner = createBailianAgent({ client: { chat: { completions: { create: async () => responses.shift() } } } });
  const env = { MODEL_FEE_RATES_JSON: JSON.stringify({ 'bailian:qwen-plus': {
    currency: 'CNY', inputPerMillionMicros: 1_000_000, outputPerMillionMicros: 2_000_000, cachedInputPerMillionMicros: 500_000,
  } }) };
  let engine = createEngine({ dbPath, agentRunner, stepDelayMs: 0, env });
  t.after(() => { engine.close(); rmSync(dir, { recursive: true, force: true }); });
  const created = engine.createTask({ agentMode: 'bailian', assets: ['BTC'], budgetMicros: 1000 });
  const task = await engine.waitForTask(created.id);
  assert.equal(task.status, 'completed');
  engine.close();
  engine = createEngine({ dbPath, env: {} });
  const fees = engine.getTaskFees(created.id);
  assert.deepEqual(fees.serviceFees, { currency: 'USDC', simulated: true, budgetMicros: 1000, spentMicros: 1000, reservedMicros: 0 });
  assert.equal(fees.modelCalls.length, 2);
  assert.deepEqual(fees.modelCalls.map(r => r.responseId), ['turn-one', 'turn-two']);
  assert.equal(fees.modelCalls[0].inputTokens, 1000);
  assert.equal(fees.modelCalls[0].estimate.amountMicros, '1100');
  assert.equal(fees.modelCalls[0].estimate.currency, 'CNY');
  assert.equal(fees.modelCalls[1].billingStatus, 'unmeasured');
  assert.equal(fees.modelCalls[1].estimate, null);
  assert.deepEqual(fees.networkFees, []);
});

test('failed model calls remain in the fee ledger without an invented amount', async t => {
  const agentRunner = createBailianAgent({ client: { chat: { completions: { create: async () => { throw new Error('provider unreachable'); } } } } });
  const engine = createEngine({ agentRunner, stepDelayMs: 0 });
  t.after(() => engine.close());
  const created = engine.createTask({ agentMode: 'bailian', assets: ['BTC'], budgetMicros: 1000 });
  const task = await engine.waitForTask(created.id);
  assert.equal(task.status, 'failed');
  const fees = engine.getTaskFees(created.id);
  assert.equal(fees.serviceFees.spentMicros, 0);
  assert.equal(fees.modelCalls[0].status, 'provider_error');
  assert.equal(fees.modelCalls[0].estimate, null);
});

test('chain verification stores L2 and L1 fees by transaction and does not modify budget', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-network-fees-'));
  const engine = createEngine({
    stepDelayMs: 0, allowUnsignedLiveMandates: true,
    livePurchase: async () => ({ data: { symbol: 'BTC', priceUSD: 100 }, transactionHash }),
  });
  const networkFee = measureNetworkFee({ gasUsed: 21_000n, effectiveGasPrice: 2_000_000n, l1Fee: 0n, from: feePayer });
  const partial = measureNetworkFee({ gasUsed: 21_000n, effectiveGasPrice: 2_000_000n });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.l2AndL1FeeWei, null);
  const server = createApp({
    engine, evidenceDir: dir, walletInfo: () => ({ payer, payTo }),
    verifyPayment: async args => ({ ...args, verified: true, logIndex: 1, networkFee }),
  }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const created = engine.createTask({ settlementMode: 'base-sepolia', assets: ['BTC'], budgetMicros: 1000 });
  const task = await engine.waitForTask(created.id);
  assert.equal(task.payments.length, 1);
  assert.deepEqual(engine.getTaskFees(created.id).unmeasuredNetworkPaymentIds, [task.payments[0].id]);
  const url = `http://127.0.0.1:${server.address().port}/api/tasks/${created.id}`;
  for (let n = 0; n < 2; n++) {
    const response = await fetch(`${url}/verify-chain`, { method: 'POST' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).verified, true);
  }
  const fees = await fetch(`${url}/fees`).then(response => response.json());
  assert.equal(fees.networkFees.length, 1);
  assert.equal(fees.networkFees[0].l2AndL1FeeWei, '42000000000');
  assert.equal(fees.networkFees[0].feePayer, feePayer);
  assert.deepEqual(fees.networkFees[0].paymentIds, [task.payments[0].id]);
  assert.deepEqual(fees.unmeasuredNetworkPaymentIds, []);
  assert.equal(fees.serviceFees.spentMicros, 1000);
  assert.equal(fees.serviceFees.reservedMicros, 0);
});
