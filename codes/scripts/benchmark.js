import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createEngine } from '../server/engine.js';
import { STRESS_SCENARIOS } from '../server/stress.js';
import {
  compactComparison, parseFaultRate, parseRepeat, parseSeed,
  summarizeComparisons, summaryRows,
} from './lib/statistics.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const workload = arg('workload', 'assets');
if (!['assets', 'hours'].includes(workload)) {
  console.error(`未知实验负载：${workload}。可用：assets、hours。`);
  process.exit(1);
}

let repeats;
let faultRate;
let seed;
try {
  repeats = parseRepeat(arg('repeat', 1));
  faultRate = parseFaultRate(arg('fault-rate', null));
  seed = parseSeed(arg('seed', 42));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const stress = process.argv.includes('--stress');
const scenarioNames = stress ? STRESS_SCENARIOS.map(item => item.id)
  : ['normal', 'lost_response', 'timeout_after_payment', 'duplicate', 'concurrent', 'revoke_pending'];
const repetitions = [];

for (let repetition = 0; repetition < repeats; repetition++) {
  const faultSeed = (seed + repetition) >>> 0;
  const engine = createEngine({ dbPath: ':memory:', stepDelayMs: 1 });
  const comparisons = [];
  try {
    for (const scenario of scenarioNames) {
      const budgetMicros = workload === 'hours'
        ? (scenario === 'concurrent' ? 120000 : 240000)
        : (scenario === 'concurrent' ? 2000 : 5000);
      const comparison = await engine.runComparison({
        prompt: workload === 'hours' ? '购买最后 24 根 BTC-USD 小时 K 线并总结。' : '比较三份固定合成市场数据。',
        assets: workload === 'hours' ? ['BTC'] : ['BTC', 'ETH', 'SOL'],
        workload, scenario, budgetMicros,
        ...(faultRate === null ? {} : { faultRate, faultSeed }),
      });
      comparisons.push(comparison);
      console.log(`完成：第 ${repetition + 1}/${repeats} 次 ${scenario}`);
    }
  } finally {
    engine.close();
  }
  repetitions.push({ seed: faultSeed, comparisons });
}

const firstComparisons = repetitions[0].comparisons;
const compactRepetitions = repetitions.map(repetition => ({
  seed: repetition.seed,
  comparisons: repetition.comparisons.map(compactComparison),
}));
const summary = summarizeComparisons(compactRepetitions);
const rows = firstComparisons.flatMap(comparison => comparison.runs.map(run => ({
  scenario: comparison.scenario, strategy: run.strategy, budgetMicros: comparison.budgetMicros, status: run.status, ...run.metrics,
})));

const directory = path.join(root, 'reports');
mkdirSync(directory, { recursive: true });
const suffix = workload === 'hours' ? '-hours' : '';
const deterministic = repeats === 1 && faultRate === null;
const baseName = arg('out', `benchmark${stress ? '-stress' : ''}${suffix}${deterministic ? '' : '-repeated'}`);
if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(baseName)) {
  console.error('--out 须为小写字母、数字或连字符组成的文件名前缀。');
  process.exit(1);
}
writeFileSync(path.join(directory, `${baseName}.json`), JSON.stringify({
  _中文说明: '本文件记录本地模拟对照实验，不代表真实链上交易。英文字段用于脚本、CSV 和统计程序兼容；指标口径见 reports/README.md。',
  generatedAt: new Date().toISOString(),
  mode: 'simulated',
  workload,
  description: deterministic
    ? 'Deterministic injected scenarios. One run per strategy/scenario; not a statistical performance benchmark.'
    : `Seeded repeated scenarios: ${repeats} repetition(s), faultRate=${faultRate === null ? 'fixed schedule' : faultRate}, seed=${seed}.`,
  repeats,
  config: { repeats, faultRate, seed, scenarios: scenarioNames },
  comparisons: firstComparisons,
  repetitions: compactRepetitions,
  summary,
}, null, 2));

const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
const csv = '﻿' + [keys.map(csvCell).join(','), ...rows.map(row => keys.map(key => csvCell(row[key])).join(','))].join('\r\n');
writeFileSync(path.join(directory, `${baseName}.csv`), csv);

const summaryData = summaryRows(summary);
const summaryKeys = [...new Set(summaryData.flatMap(row => Object.keys(row)))];
const summaryCsv = '﻿' + [summaryKeys.map(csvCell).join(','), ...summaryData.map(row => summaryKeys.map(key => csvCell(row[key])).join(','))].join('\r\n');
writeFileSync(path.join(directory, `${baseName}-summary.csv`), summaryCsv);

if (deterministic) {
  console.table(rows.map(row => ({
    scenario: row.scenario, strategy: row.strategy, payments: row.paymentCount,
    duplicates: row.duplicatePayments, budgetDeviation: row.budgetDeviationMicros,
    overspend: row.overspendMicros, completion: row.completionRate,
    estimatedInterventions: row.estimatedHumanInterventions, manualActions: row.actualManualActions,
  })));
} else {
  console.table(summaryData.map(row => ({
    scenario: row.scenario, strategy: row.strategy, runs: row.runs,
    payments: row.paymentCountMean, duplicates: row.duplicatePaymentsMean,
    budgetDeviation: row.budgetDeviationMicrosMean, overspend: row.overspendMicrosMean,
    completion: row.completionRateMean,
    estimatedInterventions: row.estimatedHumanInterventionsMean,
    manualActions: row.actualManualActionsMean,
  })));
}
console.log(`已保存 reports/${baseName}.json、${baseName}.csv 和 ${baseName}-summary.csv。`);
console.log(deterministic
  ? '数据来自本次实际执行的模拟实验。'
  : `数据来自 ${repeats} 次实际执行的模拟实验；summary 包含均值、样本标准差和 95% 正态近似区间。`);
