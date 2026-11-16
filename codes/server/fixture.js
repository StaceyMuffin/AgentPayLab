import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Ported from Codes/mvp/src/fixture.ts. The snapshot is frozen; an existing but
// invalid file must fail loudly instead of silently falling back to synthetic
// data.
export const HOUR_MS = 60 * 60 * 1000;
export const HOUR_WINDOW = 24;

export function defaultFixturePath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/btc-usd-1h-week.json');
}

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

/** Stable field order so the checksum does not depend on JSON formatting. */
export function canonicalCandles(candles) {
  return candles.map(c => ({
    hour: c.hour, time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
  }));
}

export function fixtureChecksum(candles) {
  return sha256Hex(JSON.stringify(canonicalCandles(candles)));
}

export function validateFixture(file) {
  if (!file?.meta || !Array.isArray(file.candles)) throw new Error('行情快照无效：缺少 meta 或 candles。');
  if (file.meta.count !== file.candles.length) {
    throw new Error(`行情快照数量不一致：meta=${file.meta.count} candles=${file.candles.length}。`);
  }
  if (file.candles.length < HOUR_WINDOW) {
    throw new Error(`行情快照至少需要 ${HOUR_WINDOW} 根小时线，实际 ${file.candles.length}。`);
  }
  let previousTime = -Infinity;
  file.candles.forEach((candle, index) => {
    if (candle.hour !== index) throw new Error(`行情快照 hour 索引不连续：位置 ${index} 为 ${candle.hour}。`);
    const values = [candle.open, candle.high, candle.low, candle.close, candle.volume];
    if (!values.every(Number.isFinite)) throw new Error(`行情快照 hour ${index} 含非数字 OHLCV。`);
    if (candle.high < Math.max(candle.open, candle.close)) throw new Error(`行情快照 hour ${index} 的最高价低于开/收盘价。`);
    if (candle.low > Math.min(candle.open, candle.close)) throw new Error(`行情快照 hour ${index} 的最低价高于开/收盘价。`);
    if (candle.time !== undefined) {
      if (candle.time <= previousTime) throw new Error(`行情快照 hour ${index} 的时间不是严格递增。`);
      previousTime = candle.time;
    }
  });
  const checksum = fixtureChecksum(file.candles);
  if (checksum !== file.meta.normalizedSha256) {
    throw new Error(`行情快照校验和不匹配：文件 ${file.meta.normalizedSha256}，计算 ${checksum}。`);
  }
}

export function loadFixture(path = defaultFixturePath()) {
  const file = JSON.parse(readFileSync(path, 'utf8'));
  validateFixture(file);
  return file;
}

/**
 * Load the committed snapshot once. Returns null only when the file is absent;
 * an invalid file throws. DATA_MODE=synthetic forces the synthetic fixtures.
 */
let cached = null;
export function loadFixtureOrNull({ env = process.env, path = defaultFixturePath() } = {}) {
  if (env.DATA_MODE === 'synthetic') return null;
  if (!existsSync(path)) return null;
  cached ||= loadFixture(path);
  return cached;
}

export function fixtureSnapshotId(fixture) {
  return `binance-${fixture.meta.normalizedSha256.slice(0, 12)}`;
}

/** Last N closed hourly candles, used as the default hourly workload window. */
export function lastHours(fixture, count = HOUR_WINDOW) {
  return fixture.candles.slice(-count).map(candle => candle.hour);
}

export function findCandle(fixture, hour) {
  const candle = fixture.candles.find(item => item.hour === hour);
  if (!candle) throw new Error(`行情快照中没有 hour ${hour}。`);
  return candle;
}
