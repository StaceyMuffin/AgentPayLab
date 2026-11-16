import { findCandle, fixtureSnapshotId, loadFixtureOrNull } from './fixture.js';

export const SNAPSHOT_ID = 'demo-2026-11-14';
export const PRICE_MICROS = 1000;
export const SUPPORTED_ASSETS = ['BTC', 'ETH', 'SOL'];

// Deliberately fixed teaching fixtures. These are not live prices or forecasts.
const fixtures = {
  BTC: { price: 68250, change24h: 1.8, volume24h: 28400000000 },
  ETH: { price: 3480, change24h: -0.6, volume24h: 12600000000 },
  SOL: { price: 152.4, change24h: 3.2, volume24h: 3100000000 },
};

export function getMarketSnapshot(asset) {
  if (!Object.hasOwn(fixtures, asset)) throw new Error(`不支持的资产：${asset}`);
  return { unit: asset, symbol: asset, ...fixtures[asset], source: 'synthetic', snapshotId: SNAPSHOT_ID, asOf: '2026-11-14T00:00:00.000Z' };
}

/** A unit is either a synthetic asset (`BTC`) or a fixture candle (`BTC:144`). */
export function getUnitSnapshot(unit, { env = process.env } = {}) {
  if (!unit || typeof unit !== 'object') throw new Error('数据单元无效。');
  if (unit.hour === null || unit.hour === undefined) return getMarketSnapshot(unit.asset);
  const fixture = loadFixtureOrNull({ env });
  if (!fixture) throw new Error('历史行情快照不可用。');
  const candle = findCandle(fixture, unit.hour);
  const previous = unit.hour > 0 ? findCandle(fixture, unit.hour - 1) : null;
  const change = previous ? ((candle.close - previous.close) / previous.close) * 100 : 0;
  return {
    unit: unit.id, symbol: 'BTC', hour: candle.hour, time: candle.time,
    open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume,
    // `price`/`change24h` keep the existing UI contract; the label is 1h for candles.
    price: candle.close, change24h: Number(change.toFixed(3)),
    source: 'binance-snapshot', snapshotId: fixtureSnapshotId(fixture), asOf: fixture.meta.asOf,
  };
}

export function summarizeSnapshots(assets) {
  if (!assets.length) return '尚未取得市场数据；请查看请求状态与支付记录。';
  const sorted = [...assets].sort((a, b) => b.change24h - a.change24h);
  return `已取得 ${assets.length} 份固定合成数据。${sorted[0].symbol} 的示例 24 小时涨幅最高（${sorted[0].change24h > 0 ? '+' : ''}${sorted[0].change24h}%）。该结果仅用于验证付费数据任务流程，不代表实时行情或投资建议。`;
}

/** SMA / range summary over the purchased hourly candles. */
export function summarizeCandles(candles) {
  if (!candles.length) return '尚未取得小时 K 线；请查看请求状态与支付记录。';
  const closes = candles.map(candle => candle.close);
  const mean = closes.reduce((sum, value) => sum + value, 0) / closes.length;
  const first = closes[0];
  const last = closes[closes.length - 1];
  const low = Math.min(...candles.map(candle => candle.low));
  const high = Math.max(...candles.map(candle => candle.high));
  const change = ((last - first) / first) * 100;
  return `已取得 ${candles.length} 根 BTC-USD 小时 K 线（冻结快照）。收盘均值 ${mean.toFixed(2)}，区间 ${low.toFixed(2)}–${high.toFixed(2)}，窗口首尾变化 ${change >= 0 ? '+' : ''}${change.toFixed(2)}%。该结果仅用于验证付费数据任务流程，不代表实时行情或投资建议。`;
}

export function summarizeUnits(units) {
  if (units.some(unit => unit.hour !== null && unit.hour !== undefined)) return summarizeCandles(units);
  return summarizeSnapshots(units);
}
