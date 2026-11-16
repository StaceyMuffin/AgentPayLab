import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../server/engine.js';
import { getMarketSnapshot } from '../server/data.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const base = { prompt: '比较三种资产', assets: ['BTC', 'ETH', 'SOL'], budgetMicros: 5000, strategy: 'controlled', scenario: 'normal' };
const liveResult = asset => ({ data: getMarketSnapshot(asset), amountMicros: 1000, transactionHash: `0x${'ab'.repeat(32)}` });
const unknown = () => Object.assign(new Error('付款已提交，但响应未知。'), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true });
function withEngine(t, options = {}) {
  const engine = createEngine({ stepDelayMs: 2, allowUnsignedLiveMandates: true, ...options });
  t.after(() => engine.close());
  return engine;
}
async function finish(engine, input = {}) {
  const task = engine.createTask({ ...base, ...input });
  return engine.waitForTask(task.id);
}

test('normal task pays for exactly three synthetic datasets with reconciled ledgers', async t => {
  const engine = withEngine(t);
  const task = await finish(engine);
  assert.equal(task.status, 'completed');
  assert.equal(task.spentMicros, 3000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.metrics.paymentCount, 3);
  assert.equal(task.metrics.budgetDeviationMicros, -2000);
  assert.equal(task.metrics.overspendMicros, 0);
  assert.equal(task.metrics.ledgerDifferenceMicros, 0);
  assert.equal(task.metrics.actualManualActions, 0);
  assert.equal(task.metrics.estimatedHumanInterventions, 0);
  assert.equal(task.result.assets.length, 3);
  assert.ok(task.payments.every(p => p.simulated && p.transactionHash === undefined));
  assert.ok(task.result.assets.every(a => a.source === 'synthetic'));
});

test('lost response exposes baseline duplicate payment and accounting difference', async t => {
  const engine = withEngine(t);
  const task = await finish(engine, { strategy: 'baseline', scenario: 'lost_response' });
  assert.equal(task.status, 'completed');
  assert.equal(task.metrics.paymentCount, 4);
  assert.equal(task.metrics.duplicatePayments, 1);
  assert.equal(task.metrics.duplicateMicros, 1000);
  assert.equal(task.metrics.ledgerDifferenceMicros, 1000);
  assert.equal(task.spentMicros, 3000);
  const reconciled = await engine.reconcileTask(task.id);
  assert.equal(reconciled.spentMicros, 4000);
  assert.equal(reconciled.metrics.ledgerDifferenceMicros, 0);
  assert.equal(reconciled.metrics.manualInterventions, 1);
  assert.equal(reconciled.metrics.actualManualActions, 1);
  assert.equal(reconciled.metrics.duplicatePayments, 1, 'reconciliation does not erase a duplicate');
});

test('both idempotent strategies replay the paid result without new settlement', async t => {
  const engine = withEngine(t);
  for (const strategy of ['idempotent', 'controlled']) {
    const task = await finish(engine, { strategy, scenario: 'lost_response', budgetMicros: 3000 });
    assert.equal(task.status, 'completed');
    assert.equal(task.metrics.paymentCount, 3);
    assert.equal(task.metrics.duplicatePayments, 0);
    assert.equal(task.metrics.ledgerDifferenceMicros, 0);
    assert.equal(task.reservedMicros, 0);
    assert.equal(task.requests[0].attempts, 2);
    assert.ok(task.events.some(e => e.type === 'cache_hit'));
  }
});

test('after-settlement timeout is recorded separately and recovers safely', async t => {
  const engine = withEngine(t);
  const task = await finish(engine, { scenario: 'timeout_after_payment', budgetMicros: 3000 });
  assert.equal(task.status, 'completed');
  assert.ok(task.events.some(e => e.type === 'payment_timeout'));
  assert.equal(task.metrics.paymentCount, 3);
  assert.equal(task.metrics.duplicatePayments, 0);
});

test('duplicate parallel submissions coalesce only with idempotency', async t => {
  const engine = withEngine(t);
  const baseline = await finish(engine, { strategy: 'baseline', scenario: 'duplicate' });
  const controlled = await finish(engine, { strategy: 'controlled', scenario: 'duplicate' });
  assert.equal(baseline.metrics.paymentCount, 4);
  assert.equal(baseline.metrics.duplicatePayments, 1);
  assert.equal(controlled.metrics.paymentCount, 3);
  assert.equal(controlled.requests[0].attempts, 2);
  assert.ok(controlled.events.some(e => e.type === 'deduplicated'));
});

test('atomic reservation prevents concurrent overspend and does not fake completion', async t => {
  const engine = withEngine(t);
  const comparison = await engine.runComparison({ ...base, scenario: 'concurrent', budgetMicros: 2000 });
  assert.equal(comparison.runs.length, 3);
  const [baseline, idempotent, controlled] = comparison.runs;
  assert.equal(baseline.metrics.overspendMicros, 1000);
  assert.equal(baseline.metrics.budgetDeviationMicros, 1000);
  assert.equal(idempotent.metrics.overspendMicros, 1000);
  assert.equal(controlled.metrics.overspendMicros, 0);
  assert.equal(controlled.metrics.budgetDeviationMicros, 0);
  assert.equal(controlled.spentMicros, 2000);
  assert.equal(controlled.metrics.completedAssets, 2);
  assert.equal(controlled.metrics.blockedRequests, 1);
  assert.equal(controlled.status, 'partial');
  assert.equal(engine.listComparisons().length, 1);
});

test('revocation blocks new admissions but permits pre-admitted settlement', async t => {
  const engine = withEngine(t, { stepDelayMs: 15 });
  const comparison = await engine.runComparison({ ...base, scenario: 'revoke_pending' });
  const controlled = comparison.runs.find(r => r.strategy === 'controlled');
  assert.equal(controlled.status, 'revoked');
  assert.equal(controlled.metrics.postRevokeAdmissions, 0);
  assert.equal(controlled.metrics.lateSettlements, 1);
  assert.equal(controlled.metrics.completedAssets, 1);
  assert.equal(controlled.metrics.blockedRequests, 2);
  assert.equal(controlled.spentMicros, 1000);
  const baseline = comparison.runs.find(r => r.strategy === 'baseline');
  assert.equal(baseline.metrics.postRevokeAdmissions, 2);
});

test('manual revocation is idempotent and immediately rejects future admissions', async t => {
  const engine = withEngine(t, { stepDelayMs: 15 });
  const initial = engine.createTask(base);
  engine.revokeTask(initial.id);
  engine.revokeTask(initial.id);
  const task = await engine.waitForTask(initial.id);
  assert.equal(task.status, 'revoked');
  assert.equal(task.payments.length, 0);
  assert.equal(task.events.filter(e => e.type === 'revoked').length, 1);
  assert.equal(task.metrics.blockedRequests, 3);
});

test('unknown live payment makes only one recovery-only replay and preserves budget', async t => {
  const calls = [];
  const engine = withEngine(t, { livePurchase: async input => {
    calls.push(input);
    throw Object.assign(new Error('rpc unavailable after signature'), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true });
  } });
  const task = await finish(engine, { assets: ['BTC'], budgetMicros: 1000, settlementMode: 'base-sepolia' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.recoveryOnly), [false, true]);
  assert.equal(calls[0].paymentId, calls[1].paymentId);
  assert.equal(task.requests[0].status, 'unknown');
  assert.equal(task.reservedMicros, 1000);
  assert.equal(task.spentMicros, 0);
  assert.equal(task.metrics.unknownPayments, 1);
  assert.equal(task.metrics.recoveryAttempts, 1);
  assert.equal(task.metrics.recoverySuccesses, 0);
  assert.equal(task.events.filter(e => e.type === 'admitted').length, 1);
  assert.equal((await engine.reconcileTask(task.id)).reservedMicros, 1000);
});

test('live response-loss and timeout recover with the original admission and exactly one reservation', async t => {
  for (const scenario of ['lost_response', 'timeout_after_payment']) {
    const calls = [];
    let engine;
    engine = withEngine(t, { livePurchase: async input => {
      calls.push(input);
      const current = engine.getTask(input.taskId);
      assert.equal(current.reservedMicros, 1000);
      assert.equal(current.spentMicros, 0);
      assert.equal(current.events.filter(e => e.type === 'admitted').length, 1);
      if (!input.recoveryOnly) { assert.equal(input.fault, scenario); throw unknown(); }
      assert.equal(input.fault, undefined);
      return liveResult(input.asset);
    } });
    const task = await finish(engine, { assets: ['BTC'], budgetMicros: 1000, settlementMode: 'base-sepolia', scenario });
    assert.equal(task.status, 'completed');
    assert.equal(task.error, null);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].paymentId, calls[1].paymentId);
    assert.equal(task.spentMicros, 1000);
    assert.equal(task.reservedMicros, 0);
    assert.equal(task.metrics.paymentCount, 1);
    assert.equal(task.metrics.recoverySuccesses, 1);
    assert.equal(task.requests[0].attempts, 2);
    assert.equal(task.payments[0].admittedSequence, task.requests[0].admittedSequence);
    assert.ok(!task.events.some(e => e.type === 'payment_required_simulated'));
    assert.equal(task.metrics.paymentProtocol, 'x402-http-v2');
  }
});

test('model re-requests of an unresolved operation cannot multiply automatic recovery attempts', async t => {
  let calls = 0;
  const engine = withEngine(t, {
    livePurchase: async () => { calls++; throw unknown(); },
    agentRunner: async ({ getMarketData }) => {
      for (let i = 0; i < 3; i++) await assert.rejects(getMarketData('BTC'), { code: 'PAYMENT_OUTCOME_UNKNOWN' });
      return { summary: '该付款仍未知，没有数据。' };
    },
  });
  const task = await finish(engine, { assets: ['BTC'], budgetMicros: 1000, settlementMode: 'base-sepolia', agentMode: 'bailian' });
  assert.equal(calls, 2);
  assert.equal(task.reservedMicros, 1000);
  assert.equal(task.events.filter(e => e.type === 'admitted').length, 1);
  assert.equal(task.metrics.recoveryAttempts, 1);
});

test('live duplicate and concurrent tasks retain trusted budget and deduplication controls', async t => {
  const calls = [];
  const engine = withEngine(t, { livePurchase: async input => { calls.push(input); await sleep(5); return liveResult(input.asset); } });
  const duplicate = await finish(engine, { settlementMode: 'base-sepolia', scenario: 'duplicate' });
  assert.equal(duplicate.status, 'completed');
  assert.equal(calls.length, 3);
  assert.equal(duplicate.metrics.paymentCount, 3);
  assert.ok(duplicate.events.some(e => e.type === 'deduplicated'));
  const concurrent = await finish(engine, { settlementMode: 'base-sepolia', scenario: 'concurrent', budgetMicros: 2000 });
  assert.equal(calls.length, 5);
  assert.equal(concurrent.spentMicros, 2000);
  assert.equal(concurrent.reservedMicros, 0);
  assert.equal(concurrent.metrics.completedAssets, 2);
  assert.equal(concurrent.metrics.blockedRequests, 1);
  assert.equal(concurrent.metrics.overspendMicros, 0);
});

test('manual recovery excludes concurrent recovery and clears the error only after delivery', async t => {
  let calls = 0;
  let resolveRecovery;
  const engine = withEngine(t, { livePurchase: async input => {
    calls++;
    if (calls <= 2) throw unknown();
    assert.equal(input.recoveryOnly, true);
    return new Promise(resolve => { resolveRecovery = () => resolve(liveResult(input.asset)); });
  } });
  const initial = engine.createTask({ ...base, assets: ['BTC'], budgetMicros: 1000, settlementMode: 'base-sepolia' });
  await assert.rejects(engine.recoverTask(initial.id), { code: 'TASK_BUSY', status: 409 });
  const failed = await engine.waitForTask(initial.id);
  assert.equal(failed.status, 'failed');
  assert.ok(failed.error);
  const recovering = engine.recoverTask(initial.id);
  assert.equal(engine.getTask(initial.id).status, 'running');
  await assert.rejects(engine.recoverTask(initial.id), { code: 'TASK_BUSY' });
  resolveRecovery();
  const task = await recovering;
  assert.equal(task.status, 'completed');
  assert.equal(task.error, null);
  assert.equal(task.spentMicros, 1000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.metrics.manualInterventions, 1);
  assert.equal(task.metrics.recoveryAttempts, 2);
  assert.equal(task.metrics.recoverySuccesses, 1);
  assert.equal(task.events.filter(e => e.type === 'admitted').length, 1);
  await engine.recoverTask(initial.id);
  assert.equal(calls, 3, 'completed recovery is a no-op');
});

test('manual recovery never releases unknown reservation on missing old authorization', async t => {
  let calls = 0;
  const engine = withEngine(t, { livePurchase: async () => {
    calls++;
    if (calls <= 2) throw unknown();
    throw Object.assign(new Error('原授权不可读。'), { code: 'PAYMENT_NOT_SUBMITTED' });
  } });
  const initial = await finish(engine, { assets: ['BTC'], settlementMode: 'base-sepolia', budgetMicros: 1000 });
  const task = await engine.recoverTask(initial.id);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /原授权不可读/);
  assert.equal(task.reservedMicros, 1000);
  assert.equal(task.spentMicros, 0);
  assert.equal(task.metrics.unknownPayments, 1);
});

test('manual recovery after revocation only delivers the pre-admitted paid result', async t => {
  let calls = 0;
  const engine = withEngine(t, { stepDelayMs: 12, livePurchase: async input => {
    calls++;
    if (calls <= 2) throw unknown();
    assert.equal(input.recoveryOnly, true);
    return liveResult(input.asset);
  } });
  const initial = await finish(engine, { settlementMode: 'base-sepolia', scenario: 'revoke_pending' });
  assert.equal(initial.status, 'revoked');
  assert.equal(initial.metrics.completedAssets, 0);
  assert.equal(initial.reservedMicros, 1000);
  const task = await engine.recoverTask(initial.id);
  assert.equal(calls, 3);
  assert.equal(task.status, 'revoked');
  assert.equal(task.revokedAt, initial.revokedAt);
  assert.equal(task.metrics.completedAssets, 1);
  assert.equal(task.metrics.postRevokeAdmissions, 0);
  assert.equal(task.spentMicros, 1000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.events.filter(e => e.type === 'admitted').length, 1);
});

test('restart recovery reuses the persisted admission and never starts remaining requests', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-live-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'test.sqlite');
  let entered;
  const submitted = new Promise(resolve => { entered = resolve; });
  let releaseOriginal;
  let originalInput;
  const first = createEngine({ dbPath, stepDelayMs: 0, allowUnsignedLiveMandates: true, livePurchase: input => {
    originalInput = input;
    entered();
    return new Promise(resolve => { releaseOriginal = () => resolve(liveResult(input.asset)); });
  } });
  const initial = first.createTask({ ...base, settlementMode: 'base-sepolia' });
  await submitted;
  const admission = first.getTask(initial.id).requests[0].admittedSequence;
  first.close();
  let calls = 0;
  const second = withEngine(t, { dbPath, livePurchase: async input => {
    calls++;
    assert.equal(input.recoveryOnly, true);
    assert.equal(input.paymentId, originalInput.paymentId);
    assert.equal(second.getTask(input.taskId).reservedMicros, 1000);
    return liveResult(input.asset);
  } });
  assert.equal(second.getTask(initial.id).status, 'interrupted');
  const task = await second.recoverTask(initial.id);
  releaseOriginal();
  assert.equal(calls, 1);
  assert.equal(task.status, 'partial');
  assert.equal(task.spentMicros, 1000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.requests.length, 1);
  assert.equal(task.requests[0].admittedSequence, admission);
  assert.equal(task.events.filter(e => e.type === 'admitted').length, 1);
  assert.match(task.error, /2 份数据仍未交付/);
});

test('proven unsubmitted live payment releases reservation', async t => {
  const engine = withEngine(t, { livePurchase: async () => {
    throw Object.assign(new Error('missing configuration'), { code: 'NOT_CONFIGURED' });
  } });
  const task = await finish(engine, { assets: ['BTC'], settlementMode: 'base-sepolia' });
  assert.equal(task.requests[0].status, 'failed');
  assert.equal(task.reservedMicros, 0);
});

test('restart interrupts active task without releasing unresolved reservation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-engine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'test.sqlite');
  const first = createEngine({ dbPath, stepDelayMs: 100 });
  const initial = first.createTask({ ...base, assets: ['BTC'] });
  await sleep(65);
  assert.equal(first.getTask(initial.id).reservedMicros, 1000);
  first.close();
  const second = withEngine(t, { dbPath });
  const resumed = second.getTask(initial.id);
  assert.equal(resumed.status, 'interrupted');
  assert.equal(resumed.reservedMicros, 1000);
  assert.equal(resumed.requests[0].status, 'unknown');
  assert.equal((await second.reconcileTask(initial.id)).reservedMicros, 1000);
});

test('completed task and merchant evidence survive restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-persistence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'test.sqlite');
  const first = createEngine({ dbPath, stepDelayMs: 0 });
  const task = await finish(first, { scenario: 'lost_response', strategy: 'baseline' });
  first.close();
  const second = withEngine(t, { dbPath });
  const restored = second.getTask(task.id);
  assert.equal(restored.metrics.paymentCount, 4);
  assert.equal(restored.metrics.ledgerDifferenceMicros, 1000);
  assert.equal(restored.events.length, task.events.length);
});

test('LLM adapter uses trusted tool and cannot expand allowed assets', async t => {
  let rejected = false;
  const engine = withEngine(t, { agentRunner: async ({ getMarketData, onEvent }) => {
    onEvent({ type: 'agent_thinking', message: '模型请求工具' });
    try { await getMarketData('DOGE'); } catch (error) { rejected = error.code === 'ASSET_NOT_ALLOWED'; }
    await getMarketData('BTC');
    return { summary: 'LLM 总结示例' };
  } });
  const task = await finish(engine, { assets: ['BTC'], agentMode: 'openai' });
  assert.ok(rejected);
  assert.equal(task.status, 'completed');
  assert.equal(task.result.summary, 'LLM 总结示例');
  assert.equal(task.metrics.paymentCount, 1);
});

test('missing adapters, invalid budgets and unsafe live faults fail before task creation', t => {
  const engine = withEngine(t);
  assert.throws(() => engine.createTask({ ...base, agentMode: 'openai' }), /尚未配置/);
  assert.throws(() => engine.createTask({ ...base, settlementMode: 'base-sepolia' }), /尚未配置/);
  assert.throws(() => engine.createTask({ ...base, budgetMicros: 1.2 }), /预算/);
  assert.throws(() => engine.createTask({ ...base, budgetMicros: -1 }), /预算/);
  assert.throws(() => engine.createTask({ ...base, assets: ['BTC', 'BTC'] }), /重复/);
  assert.equal(engine.listTasks().length, 0);
});

test('trusted engine itself forbids real payments through relaxed baseline strategies', t => {
  let calls = 0;
  const engine = withEngine(t, { livePurchase: async () => { calls++; throw new Error('must not be reached'); } });
  for (const strategy of ['baseline', 'idempotent']) {
    assert.throws(() => engine.createTask({ ...base, strategy, settlementMode:'base-sepolia' }), /完整控制器/);
  }
  assert.equal(calls,0);
  assert.equal(engine.listTasks().length,0);
});

test('Bailian model execution receives only the same trusted budget-constrained data tool', async t => {
  const engine = withEngine(t,{agentRunner:async ({agentMode,getMarketData})=>{
    assert.equal(agentMode,'bailian');
    await getMarketData('BTC');
    await assert.rejects(()=>getMarketData('ETH'),/预算或撤销/);
    return {summary:'百炼示例工具循环：预算只允许一份数据。'};
  }});
  const task = await finish(engine,{agentMode:'bailian',assets:['BTC','ETH'],budgetMicros:1000});
  assert.equal(task.status,'partial');
  assert.equal(task.spentMicros,1000);
  assert.equal(task.metrics.overspendMicros,0);
  assert.equal(task.result.assets.length,1);
});
