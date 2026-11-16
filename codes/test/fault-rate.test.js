import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../server/engine.js';

const base = {
  prompt: '比较三份数据', assets: ['BTC', 'ETH', 'SOL'], budgetMicros: 5000,
  scenario: 'lost_response', strategy: 'controlled',
};

const byStrategy = comparison => Object.fromEntries(comparison.runs.map(run => [run.strategy, run]));

test('faultRate 0 disables injected faults', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const task = await engine.waitForTask(engine.createTask({ ...base, faultRate: 0, faultSeed: 7 }).id);
  assert.equal(task.status, 'completed');
  assert.equal(task.metrics.paymentCount, 3);
  assert.equal(task.metrics.duplicatePayments, 0);
  assert.equal(task.events.filter(event => event.type === 'response_lost').length, 0);
});

test('faultRate 1 injects on every unit and preserves the idempotency contrast', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  const comparison = await engine.runComparison({ ...base, faultRate: 1, faultSeed: 7 });
  const arms = byStrategy(comparison);
  assert.equal(arms.controlled.metrics.paymentCount, 3);
  assert.equal(arms.controlled.metrics.duplicatePayments, 0);
  assert.equal(arms.controlled.metrics.completedUnits, 3);
  assert.equal(arms.idempotent.metrics.paymentCount, 3);
  assert.equal(arms.baseline.metrics.paymentCount, 6);
  assert.equal(arms.baseline.metrics.duplicatePayments, 3);
  assert.equal(arms.controlled.events.filter(event => event.type === 'response_lost').length, 3);
});

test('the same fault seed reproduces the same schedule', async t => {
  const first = createEngine({ stepDelayMs: 1 });
  const second = createEngine({ stepDelayMs: 1 });
  t.after(() => { first.close(); second.close(); });
  const input = { ...base, faultRate: 0.5, faultSeed: 123 };
  const a = byStrategy(await first.runComparison(input));
  const b = byStrategy(await second.runComparison(input));
  for (const strategy of ['baseline', 'idempotent', 'controlled']) {
    assert.equal(a[strategy].metrics.paymentCount, b[strategy].metrics.paymentCount);
    assert.equal(a[strategy].metrics.duplicatePayments, b[strategy].metrics.duplicatePayments);
    assert.equal(a[strategy].status, b[strategy].status);
  }
});

test('engine validation rejects invalid fault controls', async t => {
  const engine = createEngine({ stepDelayMs: 1 });
  t.after(() => engine.close());
  assert.throws(() => engine.createTask({ ...base, faultRate: 2 }), /故障比例/);
  assert.throws(() => engine.createTask({ ...base, faultSeed: -1 }), /故障种子/);
});
