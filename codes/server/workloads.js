import { findCandle, fixtureSnapshotId, lastHours, loadFixtureOrNull, HOUR_WINDOW } from './fixture.js';
import { SNAPSHOT_ID, SUPPORTED_ASSETS } from './data.js';

export const ASSET_PRICE_MICROS = 1000;
export const HOUR_PRICE_MICROS = 10000;

export const WORKLOADS = [
  { id: 'assets', label: '3 资产快照', priceMicros: ASSET_PRICE_MICROS, defaultBudgetMicros: 5000, description: 'BTC / ETH / SOL 固定合成快照，每次 0.001 USDC。' },
  { id: 'hours', label: '24 小时历史 K 线', priceMicros: HOUR_PRICE_MICROS, defaultBudgetMicros: HOUR_PRICE_MICROS * HOUR_WINDOW, description: 'Binance BTC-USD 冻结快照的最后 24 根小时线，每次 0.01 USDC。' },
];

export function workloadSpec(id) {
  return WORKLOADS.find(item => item.id === id) || null;
}

/**
 * Resolve a workload into concrete units. Price is derived server-side from the
 * workload, never from client input; the HTTP and engine validators both call
 * this so they cannot drift.
 */
export function resolveWorkload({ workload = 'assets', assets = ['BTC', 'ETH', 'SOL'], hours } = {}, env = process.env) {
  if (workload === 'assets') {
    return {
      workload,
      units: assets.map(asset => ({ id: asset, asset, hour: null })),
      priceMicros: ASSET_PRICE_MICROS,
      snapshotId: SNAPSHOT_ID,
      defaultBudgetMicros: 5000,
      hours: null,
    };
  }
  if (workload !== 'hours') throw new Error('未知实验负载。');
  const fixture = loadFixtureOrNull({ env });
  if (!fixture) throw new Error('历史行情快照不可用：缺少 fixtures/btc-usd-1h-week.json 或已设置 DATA_MODE=synthetic。');
  let selected;
  if (hours === undefined || hours === null) selected = lastHours(fixture, HOUR_WINDOW);
  else {
    if (!Array.isArray(hours) || !hours.length || hours.length > HOUR_WINDOW) throw new Error(`小时窗口须为 1–${HOUR_WINDOW} 根 K 线。`);
    if (!hours.every(Number.isSafeInteger)) throw new Error('小时窗口只能包含整数 hour。');
    if (new Set(hours).size !== hours.length) throw new Error('小时窗口不能重复。');
    selected = [...hours].sort((a, b) => a - b);
  }
  for (const hour of selected) findCandle(fixture, hour);
  return {
    workload,
    units: selected.map(hour => ({ id: `BTC:${hour}`, asset: 'BTC', hour })),
    priceMicros: HOUR_PRICE_MICROS,
    snapshotId: fixtureSnapshotId(fixture),
    defaultBudgetMicros: HOUR_PRICE_MICROS * selected.length,
    hours: selected,
  };
}

/** x402 resource path for a unit. Path segments only: no query string. */
export function unitResourcePath(unit) {
  return unit.hour === null || unit.hour === undefined ? `market-data/${unit.id}` : `market-data/hour/${unit.hour}`;
}

export { SUPPORTED_ASSETS };
