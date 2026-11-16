import 'dotenv/config';
import express from 'express';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { paymentMiddlewareFromHTTPServer } from '@x402/express';
import { x402ResourceServer, x402HTTPResourceServer, HTTPFacilitatorClient, AfterSettleAbortError } from '@x402/core/server';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { declarePaymentIdentifierExtension, extractPaymentIdentifier, PAYMENT_IDENTIFIER } from '@x402/extensions/payment-identifier';
import { getUnitSnapshot } from './data.js';
import { loadFixtureOrNull, lastHours } from './fixture.js';
import { LIVE_NETWORK, PRICE_MICROS } from './adapters.js';
import { probeAuthorization, verifyTestnetPayment } from './chain.js';

const now = () => new Date().toISOString();

function ensureColumn(db, table, column, ddl) {
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some(item => item.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

function fingerprint(payload) {
  return createHash('sha256').update(JSON.stringify(payload, (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)).digest('hex');
}

export async function createLiveMerchantApp({
  payTo = process.env.X402_PAY_TO, facilitatorClient,
  dbPath = resolve(process.env.X402_MERCHANT_DB || 'data/live-merchant.sqlite'),
  probe = probeAuthorization, verify = verifyTestnetPayment,
} = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo || '')) throw new Error('请配置 X402_PAY_TO 测试网收款地址。');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS settlements (payment_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, path TEXT NOT NULL, state TEXT NOT NULL, receipt TEXT, body TEXT NOT NULL, settled_at TEXT)');
  ensureColumn(db, 'settlements', 'payer', 'TEXT');
  ensureColumn(db, 'settlements', 'nonce', 'TEXT');
  ensureColumn(db, 'settlements', 'amount_micros', 'INTEGER');
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
  const assets = ['BTC', 'ETH', 'SOL'];
  const unitByPath = new Map(assets.map(asset => [`/market-data/${asset}`, { id: asset, asset, hour: null }]));
  const fixture = loadFixtureOrNull();
  const hours = fixture ? lastHours(fixture) : [];
  for (const hour of hours) unitByPath.set(`/market-data/hour/${hour}`, { id: `BTC:${hour}`, asset: 'BTC', hour });
  const routes = Object.fromEntries([...unitByPath].map(([path, unit]) => [`GET ${path}`, {
    accepts: [{ scheme: 'exact', price: unit.hour === null ? '$0.001' : '$0.01', network: LIVE_NETWORK, payTo, maxTimeoutSeconds: 3600 }],
    description: `${unit.id} fixed ${unit.hour === null ? 'synthetic market snapshot' : 'historical hourly candle'} (not real market data)`,
    mimeType: 'application/json',
    extensions: { [PAYMENT_IDENTIFIER]: declarePaymentIdentifierExtension(true) },
  }]));
  const facilitator = facilitatorClient || new HTTPFacilitatorClient({ url: process.env.X402_FACILITATOR_URL || 'https://x402.org/facilitator' });
  const resource = new x402ResourceServer(facilitator).register(LIVE_NETWORK, new ExactEvmScheme());
  resource.onAfterSettle(async ({ paymentPayload, result }) => {
    const id = extractPaymentIdentifier(paymentPayload);
    try {
      const updated = db.prepare('UPDATE settlements SET state=?,receipt=?,settled_at=? WHERE payment_id=? AND fingerprint=?').run('settled', JSON.stringify(result), new Date().toISOString(), id, fingerprint(paymentPayload));
      if (updated.changes !== 1) throw new Error('付款记录缺失。');
    } catch (error) {
      // Settlement may already be final; never turn a storage error into permission to pay again.
      throw new AfterSettleAbortError('receipt_persistence_failed', error.message);
    }
  });
  const httpServer = new x402HTTPResourceServer(resource, routes);
  await httpServer.initialize();
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => res.json({ status: 'ready', mode: 'base-sepolia', network: LIVE_NETWORK,
    priceMicros: PRICE_MICROS, dataSource: 'synthetic', workloads: [
      { id: 'assets', priceMicros: PRICE_MICROS, units: assets },
      { id: 'hours', priceMicros: 10000, units: hours.length },
    ] }));
  app.use((req, res, next) => {
    const unit = unitByPath.get(req.path);
    if (!unit || req.method !== 'GET') return next();
    res.setHeader('Cache-Control', 'no-store');
    const header = req.get('PAYMENT-SIGNATURE');
    if (!header) return next();
    let payload, id;
    try {
      if (header.length > 24_000) throw new Error();
      payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
      id = extractPaymentIdentifier(payload);
      const bound = new URL(payload.resource?.url);
      if (!id || bound.pathname !== req.path || bound.search !== '' || req.originalUrl !== req.path) throw new Error();
    } catch { return res.status(400).json({ error: '支付标识或资源绑定无效。' }); }
    const fp = fingerprint(payload);
    const row = db.prepare('SELECT * FROM settlements WHERE payment_id=?').get(id);
    if (row) {
      if (row.fingerprint !== fp || row.path !== req.path) return res.status(409).json({ error: '相同付款标识携带了不同的授权或资源。' });
      if (row.state !== 'settled') return res.status(409).json({ error: 'payment_outcome_unknown', message: '该付款正在处理或结果未知；不得创建另一笔授权。' });
      res.setHeader('PAYMENT-RESPONSE', Buffer.from(row.receipt).toString('base64'));
      res.setHeader('X-AgentPay-Replayed', 'true');
      return res.json(JSON.parse(row.body));
    }
    const body = { data: getUnitSnapshot(unit), settlementMode: 'base-sepolia' };
    // Persist acceptance before handing an authorization to the facilitator.
    // On restart a pending row fails closed until reconcilePending finds the on-chain settlement.
    const authorization = payload.payload?.authorization ?? payload.authorization ?? {};
    const payer = typeof authorization.from === 'string' ? authorization.from : null;
    const nonce = typeof authorization.nonce === 'string' ? authorization.nonce : null;
    const amountMicros = unit.hour === null ? PRICE_MICROS : 10000;
    db.prepare('INSERT INTO settlements(payment_id,fingerprint,path,state,body,payer,nonce,amount_micros) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, fp, req.path, 'pending', JSON.stringify(body), payer, nonce, amountMicros);
    req.agentPayBody = body;
    next();
  });
  app.use(paymentMiddlewareFromHTTPServer(httpServer, undefined, undefined, false));

  /**
   * Reconcile rows left in `pending` by a crash or persistence failure.
   * The authorization nonce is deterministic, so the chain can prove whether
   * the payment settled even when the original receipt was never stored.
   * Rows without a usable authorization stay pending (fail closed).
   */
  async function reconcilePending() {
    const rows = db.prepare("SELECT * FROM settlements WHERE state = 'pending' ORDER BY rowid").all();
    const results = [];
    for (const row of rows) {
      if (!row.payer || !row.nonce) {
        results.push({ paymentId: row.payment_id, status: 'missing_authorization' });
        continue;
      }
      const amountMicros = row.amount_micros ?? (String(row.path).startsWith('/market-data/hour/') ? 10000 : PRICE_MICROS);
      try {
        const evidence = await probe({ payer: row.payer, nonce: row.nonce });
        if (!evidence?.used) {
          results.push({ paymentId: row.payment_id, status: 'not_settled' });
          continue;
        }
        if (!evidence.transactionHash) {
          results.push({ paymentId: row.payment_id, status: 'settled_without_transaction' });
          continue;
        }
        const verified = await verify({
          transactionHash: evidence.transactionHash,
          payer: row.payer,
          payTo,
          amountMicros,
        });
        if (!verified?.verified) {
          results.push({ paymentId: row.payment_id, status: 'verification_failed', transactionHash: evidence.transactionHash });
          continue;
        }
        const receipt = JSON.stringify({
          success: true, transaction: evidence.transactionHash, network: LIVE_NETWORK, payer: row.payer,
        });
        db.prepare("UPDATE settlements SET state = 'settled', receipt = ?, settled_at = ? WHERE payment_id = ? AND state = 'pending'")
          .run(receipt, now(), row.payment_id);
        results.push({
          paymentId: row.payment_id, status: 'reconciled',
          transactionHash: evidence.transactionHash, verified: Boolean(verified?.verified),
        });
      } catch (error) {
        results.push({ paymentId: row.payment_id, status: 'error', error: error.message });
      }
    }
    return {
      checkedAt: now(),
      results,
      pendingRemaining: db.prepare("SELECT COUNT(*) AS count FROM settlements WHERE state = 'pending'").get().count,
    };
  }

  app.post('/reconcile', async (_req, res, next) => {
    try { res.json(await reconcilePending()); }
    catch (error) { next(error); }
  });

  for (const [path, unit] of unitByPath) app.get(path, (req, res) => res.json(req.agentPayBody || { data: getUnitSnapshot(unit), settlementMode: 'base-sepolia' }));
  app.use((_req, res) => res.status(404).json({ error: '数据接口不存在。' }));
  app.use((_error, _req, res, _next) => res.status(503).json({ error: '数据服务暂不可用；已提交的付款需先对账。' }));
  return {
    app,
    close: () => db.close(),
    reconcilePending,
    ledger: () => db.prepare('SELECT payment_id,path,state,receipt,settled_at,payer,nonce,amount_micros FROM settlements').all(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const merchant = await createLiveMerchantApp();
    const port = Number(process.env.X402_MERCHANT_PORT || 4022);
    const server = merchant.app.listen(port, '127.0.0.1', () => console.log(`x402 测试网数据服务：http://127.0.0.1:${port}（合成市场数据，每次 0.001 测试 USDC）`));
    const stop = () => server.close(() => { merchant.close(); process.exit(0); });
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  } catch (error) { console.error(`付费数据服务启动失败：${error.message}`); process.exitCode = 1; }
}
