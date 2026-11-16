import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../server/engine.js';
import { loadFixture, validateFixture, fixtureChecksum, lastHours } from '../server/fixture.js';

const base = { prompt: '比较数据', assets: ['BTC', 'ETH', 'SOL'], budgetMicros: 5000, strategy: 'controlled', scenario: 'normal' };
const wait = (engine, input) => engine.waitForTask(engine.createTask({ ...base, ...input }).id);

test('frozen Binance snapshot passes checksum validation and rejects tampering', () => {
  const fixture = loadFixture();
  assert.equal(fixture.candles.length, 168);
  assert.equal(fixtureChecksum(fixture.candles), fixture.meta.normalizedSha256);
  assert.deepEqual(lastHours(fixture).slice(0, 2), [144, 145]);
  const tampered = structuredClone(fixture);
  tampered.candles[10].close += 1;
  assert.throws(() => validateFixture(tampered), /校验和/);
  const brokenOrder = structuredClone(fixture);
  brokenOrder.candles[3].hour = 99;
  assert.throws(() => validateFixture(brokenOrder), /索引不连续/);
});

test('hourly workload buys 24 candles at 0.01 USDC and keeps unit identity', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const task = await wait(engine, { workload: 'hours', assets: ['BTC'], budgetMicros: 240000 });
  assert.equal(task.status, 'completed');
  assert.equal(task.workload, 'hours');
  assert.equal(task.metrics.paymentCount, 24);
  assert.equal(task.spentMicros, 240000);
  assert.equal(task.metrics.completedUnits, 24);
  assert.equal(task.metrics.totalUnits, 24);
  assert.equal(task.requests[0].unitId, 'BTC:144');
  assert.equal(task.requests[0].resourcePath, 'market-data/hour/144');
  assert.equal(task.payments[0].amountMicros, 10000);
  assert.equal(task.result.assets.length, 24);
  assert.ok(task.result.assets.every(item => item.source === 'binance-snapshot'));
});

test('hourly concurrency obeys the task budget while weak arms overspend', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const comparison = await engine.runComparison({ workload: 'hours', assets: ['BTC'], scenario: 'concurrent', budgetMicros: 120000 });
  const byStrategy = Object.fromEntries(comparison.runs.map(run => [run.strategy, run]));
  assert.equal(byStrategy.controlled.metrics.completedUnits, 12);
  assert.equal(byStrategy.controlled.metrics.overspendMicros, 0);
  assert.equal(byStrategy.baseline.metrics.overspendMicros, 120000);
  assert.equal(byStrategy.idempotent.metrics.overspendMicros, 120000);
});

test('hourly lost-response faults are injected every fifth candle', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const comparison = await engine.runComparison({ workload: 'hours', assets: ['BTC'], scenario: 'lost_response', budgetMicros: 240000 });
  const byStrategy = Object.fromEntries(comparison.runs.map(run => [run.strategy, run]));
  assert.equal(byStrategy.baseline.metrics.paymentCount, 29);
  assert.equal(byStrategy.baseline.metrics.duplicatePayments, 5);
  assert.equal(byStrategy.baseline.metrics.completedUnits, 24);
  assert.equal(byStrategy.controlled.metrics.paymentCount, 24);
  assert.equal(byStrategy.controlled.metrics.duplicatePayments, 0);
  assert.equal(byStrategy.controlled.metrics.completedUnits, 24);
});

test('per-transaction cap blocks admission before signing', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const task = await wait(engine, { assets: ['BTC'], budgetMicros: 5000, perTxCapMicros: 500 });
  assert.equal(task.status, 'failed');
  assert.equal(task.metrics.paymentCount, 0);
  assert.equal(task.metrics.blockedRequests, 1);
  assert.ok(task.events.some(event => event.type === 'blocked_per_tx_cap'));
});

test('daily cap accumulates across tasks that share a mandate', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const first = await wait(engine, { assets: ['BTC'], budgetMicros: 5000, dailyCapMicros: 1500 });
  assert.equal(first.status, 'completed');
  const second = await wait(engine, { assets: ['ETH'], budgetMicros: 5000, dailyCapMicros: 1500 });
  assert.equal(second.status, 'failed');
  assert.equal(second.metrics.paymentCount, 0);
  assert.ok(second.events.some(event => event.type === 'blocked_daily_cap'));
  const other = await wait(engine, { assets: ['ETH'], budgetMicros: 5000, dailyCapMicros: 1500, mandateId: 'separate-mandate' });
  assert.equal(other.status, 'completed');
});

test('human intervention breakdown attributes duplicates and ignored revocation', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const duplicate = await wait(engine, { strategy: 'baseline', scenario: 'duplicate' });
  assert.equal(duplicate.metrics.humanInterventionBreakdown.duplicateLogicalRequests, 1);
  assert.equal(duplicate.metrics.humanInterventions, 1);
  assert.equal(duplicate.metrics.estimatedHumanInterventions, 1);
  assert.equal(duplicate.metrics.actualManualActions, 0);
  const revoked = await wait(engine, { strategy: 'baseline', scenario: 'revoke_pending' });
  assert.equal(revoked.metrics.humanInterventionBreakdown.revocationIgnoredLogicalRequests, 2);
  assert.equal(revoked.metrics.humanInterventions, 2);
  assert.equal(revoked.metrics.estimatedHumanInterventions, 2);
});

test('unresolved live payments count as human intervention without releasing budget', async t => {
  const engine = createEngine({
    stepDelayMs: 1,
    allowUnsignedLiveMandates: true,
    livePurchase: async () => { throw Object.assign(new Error('链上结果未知。'), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true }); },
  });
  t.after(() => engine.close());
  const task = await wait(engine, { assets: ['BTC'], budgetMicros: 1000, settlementMode: 'base-sepolia' });
  assert.equal(task.metrics.paymentCount, 0);
  assert.equal(task.metrics.humanInterventionBreakdown.unresolvedLogicalRequests, 1);
  assert.equal(task.reservedMicros, 1000);
  assert.equal(task.metrics.unknownPayments, 1);
});
