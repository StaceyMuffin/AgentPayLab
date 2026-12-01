const METRIC_KEYS = [
  'paymentCount', 'duplicatePayments', 'duplicateMicros', 'settledMicros',
  'budgetDeviationMicros', 'overspendMicros', 'ledgerDifferenceMicros', 'completedUnits', 'totalUnits',
  'completionRate', 'blockedRequests', 'postRevokeAdmissions', 'lateSettlements',
  'actualManualActions', 'estimatedHumanInterventions',
  'manualInterventions', 'humanInterventions', 'unknownPayments',
  'recoveryAttempts', 'recoverySuccesses', 'authorizationProbes', 'latencyMs',
  'deliveryDisputes', 'expiredUnpaid', 'waitingRequests', 'releasedReservationMicros',
];

const STATUS_KEYS = ['completed', 'partial', 'failed', 'revoked', 'interrupted', 'waiting_budget'];

export function parseRepeat(value, fallback = 1) {
  if (value === undefined || value === null || value === '') return fallback;
  const repeat = Number(value);
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 1000) {
    throw new Error('--repeat 须为 1–1000 的整数。');
  }
  return repeat;
}

export function parseFaultRate(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error('--fault-rate 须为 0–1 之间的数。');
  }
  return rate;
}

export function parseSeed(value, fallback = 42) {
  if (value === undefined || value === null || value === '') return fallback;
  const seed = Number(value);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error('--seed 须为 0–4294967295 的整数。');
  }
  return seed;
}

export function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function sampleStdDev(values) {
  if (values.length < 2) return 0;
  const average = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * Summarize one numeric metric. The interval is a normal approximation
 * (mean ± 1.96·s/√n) and is only reported when n ≥ 2.
 */
export function summarize(values) {
  const numbers = values.filter(Number.isFinite);
  if (!numbers.length) return { n: 0, mean: null, stdDev: null, min: null, max: null, ci95: null };
  const average = mean(numbers);
  const stdDev = sampleStdDev(numbers);
  const halfWidth = numbers.length > 1 ? 1.96 * stdDev / Math.sqrt(numbers.length) : null;
  return {
    n: numbers.length,
    mean: average,
    stdDev,
    min: Math.min(...numbers),
    max: Math.max(...numbers),
    ci95: halfWidth === null ? null : [average - halfWidth, average + halfWidth],
  };
}

export function summarizeRuns(runs) {
  const metrics = {};
  for (const key of METRIC_KEYS) {
    metrics[key] = summarize(runs.map(run => run.metrics?.[key]));
  }
  const statuses = Object.fromEntries(STATUS_KEYS.map(status => [status, 0]));
  for (const run of runs) statuses[run.status] = (statuses[run.status] || 0) + 1;
  return { runs: runs.length, statuses, metrics };
}

/**
 * `repetitions` is an array of `{ seed, comparisons }`, where each comparison
 * has the same scenario order and each comparison has three strategy runs.
 */
export function summarizeComparisons(repetitions) {
  if (!repetitions.length) return { repeats: 0, scenarios: [] };
  const byScenario = new Map();
  for (const repetition of repetitions) {
    for (const comparison of repetition.comparisons) {
      if (!byScenario.has(comparison.scenario)) {
        byScenario.set(comparison.scenario, { scenario: comparison.scenario, budgetMicros: comparison.budgetMicros, strategies: new Map() });
      }
      const entry = byScenario.get(comparison.scenario);
      for (const run of comparison.runs) {
        if (!entry.strategies.has(run.strategy)) entry.strategies.set(run.strategy, []);
        entry.strategies.get(run.strategy).push(run);
      }
    }
  }
  return {
    repeats: repetitions.length,
    scenarios: [...byScenario.values()].map(entry => ({
      scenario: entry.scenario,
      budgetMicros: entry.budgetMicros,
      strategies: [...entry.strategies.entries()].map(([strategy, runs]) => ({
        strategy,
        ...summarizeRuns(runs),
      })),
    })),
  };
}

export function summaryRows(summary) {
  const rows = [];
  for (const scenario of summary.scenarios) {
    for (const strategy of scenario.strategies) {
      const metric = key => strategy.metrics[key]?.mean ?? null;
      const std = key => strategy.metrics[key]?.stdDev ?? null;
      rows.push({
        scenario: scenario.scenario,
        strategy: strategy.strategy,
        runs: strategy.runs,
        completed: strategy.statuses.completed,
        partial: strategy.statuses.partial,
        failed: strategy.statuses.failed,
        revoked: strategy.statuses.revoked,
        interrupted: strategy.statuses.interrupted,
        waitingBudget: strategy.statuses.waiting_budget,
        paymentCountMean: metric('paymentCount'),
        paymentCountStd: std('paymentCount'),
        duplicatePaymentsMean: metric('duplicatePayments'),
        duplicateMicrosMean: metric('duplicateMicros'),
        budgetDeviationMicrosMean: metric('budgetDeviationMicros'),
        overspendMicrosMean: metric('overspendMicros'),
        estimatedHumanInterventionsMean: metric('estimatedHumanInterventions'),
        actualManualActionsMean: metric('actualManualActions'),
        // Compatibility column for existing report consumers.
        humanInterventionsMean: metric('humanInterventions'),
        completionRateMean: metric('completionRate'),
        deliveryDisputesMean: metric('deliveryDisputes'),
        expiredUnpaidMean: metric('expiredUnpaid'),
        releasedReservationMicrosMean: metric('releasedReservationMicros'),
        latencyMsMean: metric('latencyMs'),
      });
    }
  }
  return rows;
}

/** Return only metrics/status per run; keeps repeated JSON small. */
export function compactComparison(comparison) {
  return {
    scenario: comparison.scenario,
    budgetMicros: comparison.budgetMicros,
    runs: comparison.runs.map(run => ({
      strategy: run.strategy,
      status: run.status,
      metrics: run.metrics,
    })),
  };
}
