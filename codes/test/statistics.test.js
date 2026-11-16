import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mean, sampleStdDev, summarize, summarizeRuns, summarizeComparisons, summaryRows,
  parseRepeat, parseFaultRate, parseSeed,
} from '../scripts/lib/statistics.js';

test('CLI statistic arguments reject invalid values', () => {
  assert.equal(parseRepeat(undefined), 1);
  assert.equal(parseRepeat('5'), 5);
  assert.throws(() => parseRepeat('0'), /1–1000/);
  assert.throws(() => parseRepeat('1.5'), /1–1000/);
  assert.equal(parseFaultRate(undefined), null);
  assert.equal(parseFaultRate('0.25'), 0.25);
  assert.throws(() => parseFaultRate('1.1'), /0–1/);
  assert.equal(parseSeed(undefined), 42);
  assert.equal(parseSeed('7'), 7);
  assert.throws(() => parseSeed('-1'), /0–4294967295/);
});

test('mean, sample standard deviation and 95% interval are computed from observations', () => {
  assert.equal(mean([1, 2, 3]), 2);
  assert.equal(sampleStdDev([1, 2, 3]), 1);
  const result = summarize([1, 2, 3]);
  assert.equal(result.n, 3);
  assert.equal(result.mean, 2);
  assert.equal(result.stdDev, 1);
  assert.equal(result.min, 1);
  assert.equal(result.max, 3);
  assert.ok(result.ci95[0] < 2 && result.ci95[1] > 2);
  assert.equal(summarize([5]).ci95, null);
});

test('run summaries preserve status counts and metric statistics', () => {
  const runs = [
    { status: 'completed', metrics: { paymentCount: 3, duplicatePayments: 0, budgetDeviationMicros: -2, overspendMicros: 0, actualManualActions: 0, estimatedHumanInterventions: 0, completionRate: 1 } },
    { status: 'completed', metrics: { paymentCount: 4, duplicatePayments: 1, budgetDeviationMicros: 1, overspendMicros: 1, actualManualActions: 1, estimatedHumanInterventions: 1, completionRate: 1 } },
    { status: 'partial', metrics: { paymentCount: 2, duplicatePayments: 0, budgetDeviationMicros: -3, overspendMicros: 0, actualManualActions: 0, estimatedHumanInterventions: 0, completionRate: 0.667 } },
  ];
  const summary = summarizeRuns(runs);
  assert.equal(summary.runs, 3);
  assert.equal(summary.statuses.completed, 2);
  assert.equal(summary.statuses.partial, 1);
  assert.equal(summary.statuses.failed, 0);
  assert.equal(summary.metrics.paymentCount.mean, 3);
  assert.equal(summary.metrics.duplicatePayments.max, 1);
  assert.equal(summary.metrics.budgetDeviationMicros.mean, -4 / 3);
  assert.equal(summary.metrics.actualManualActions.max, 1);
  assert.equal(summary.metrics.completionRate.n, 3);
});

test('cross-repetition summary groups the same scenario and strategy', () => {
  const repetitions = [1, 2].map(seed => ({
    seed,
    comparisons: [{
      scenario: 'lost_response', budgetMicros: 5000,
      runs: [
        { strategy: 'controlled', status: 'completed', metrics: { paymentCount: 3, duplicatePayments: 0, budgetDeviationMicros: -2, overspendMicros: 0, actualManualActions: 0, estimatedHumanInterventions: 0, completionRate: 1 } },
        { strategy: 'baseline', status: 'completed', metrics: { paymentCount: 5, duplicatePayments: 2, budgetDeviationMicros: 0, overspendMicros: 0, actualManualActions: 0, estimatedHumanInterventions: 2, completionRate: 1 } },
      ],
    }],
  }));
  const summary = summarizeComparisons(repetitions);
  assert.equal(summary.repeats, 2);
  assert.equal(summary.scenarios[0].scenario, 'lost_response');
  const controlled = summary.scenarios[0].strategies.find(item => item.strategy === 'controlled');
  assert.equal(controlled.runs, 2);
  assert.equal(controlled.metrics.paymentCount.mean, 3);
  assert.equal(controlled.metrics.paymentCount.stdDev, 0);
  const rows = summaryRows(summary);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.strategy === 'baseline').duplicatePaymentsMean, 2);
  assert.equal(rows.find(row => row.strategy === 'controlled').budgetDeviationMicrosMean, -2);
  assert.equal(rows.find(row => row.strategy === 'baseline').estimatedHumanInterventionsMean, 2);
});
