import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { createEngine } from '../server/engine.js';
import { createLivePurchaser, deterministicNonce, LIVE_NETWORK, lookupAuthorization } from '../server/adapters.js';
import { createLiveMerchantApp } from '../server/live-merchant.js';

// These public fixture credentials must never hold funds. Only the facilitator
// is mocked: every request uses real local HTTP, official x402 middleware, the
// official client, and EVM authorization signing. No RPC or external HTTP runs.
const TEST_KEY = `0x${'11'.repeat(32)}`;
const PAY_TO = `0x${'22'.repeat(20)}`;
const PAYER = `0x${'33'.repeat(20)}`;
const RECEIPT_KEY = `0x${'44'.repeat(32)}`;
const specification = {
  prompt: '获取选定资产的固定合成数据。',
  assets: ['BTC'], budgetMicros: 1000, strategy: 'controlled',
  scenario: 'normal', agentMode: 'scripted', settlementMode: 'base-sepolia',
};

async function fixture(t, { dropSignedResponses = () => false, alterPaidResponse, amount = '1000' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-x402-flow-'));
  const resources = [];
  const http = [];
  let settlements = 0;
  const merchant = await createLiveMerchantApp({
    payTo: PAY_TO, dbPath: join(dir, 'merchant.sqlite'), receiptPrivateKey: RECEIPT_KEY,
    expectedReceiptSigner: privateKeyToAccount(RECEIPT_KEY).address,
    facilitatorClient: {
      getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: LIVE_NETWORK }], extensions: [], signers: {} }),
      verify: async () => ({ isValid: true, payer: PAYER }),
      settle: async () => ({ success: true, transaction: `0x${(++settlements).toString(16).padStart(64, '0')}`, network: LIVE_NETWORK, payer: PAYER, amount }),
    },
  });
  const server = await new Promise((resolve, reject) => {
    const listener = merchant.app.listen(0, '127.0.0.1');
    listener.once('error', reject);
    listener.once('listening', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { X402_ENABLED: 'true', X402_PRIVATE_KEY: TEST_KEY, X402_PAY_TO: PAY_TO, X402_RECEIPT_SIGNER: privateKeyToAccount(RECEIPT_KEY).address, X402_MERCHANT_URL: base };
  const fetchImpl = async (url, options) => {
    assert.equal(new URL(url).origin, base, 'integration fixture must never send requests outside its local merchant');
    const signature = new Headers(options.headers).get('PAYMENT-SIGNATURE');
    const response = await fetch(url, options);
    http.push({
      path: new URL(url).pathname, status: response.status,
      signatureHash: signature ? createHash('sha256').update(signature).digest('hex') : null,
      replayed: response.headers.get('X-AgentPay-Replayed') === 'true',
    });
    if (signature && dropSignedResponses()) {
      await response.arrayBuffer();
      throw new Error('test transport drops the actual settled HTTP response');
    }
    return signature && response.ok && alterPaidResponse ? alterPaidResponse(response) : response;
  };
  const openBuyer = () => {
    const buyer = createLivePurchaser({ env, dbPath: join(dir, 'authorizations.sqlite'), fetchImpl });
    resources.push(buyer);
    return buyer;
  };
  const openEngine = (buyer, { persistent = false, stepDelayMs = 0 } = {}) => {
    const engine = createEngine({ dbPath: persistent ? join(dir, 'engine.sqlite') : ':memory:', stepDelayMs, livePurchase: buyer, allowUnsignedLiveMandates: true });
    resources.push(engine);
    return engine;
  };
  t.after(async () => {
    for (const resource of resources.reverse()) resource.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    merchant.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { merchant, http, openBuyer, openEngine, count: () => settlements,
    lookup: input => lookupAuthorization({ ...input, dbPath:join(dir, 'authorizations.sqlite') }) };
}

async function run(engine, input = {}) {
  const created = engine.createTask({ ...specification, ...input });
  return engine.waitForTask(created.id);
}

function assertSingleAdmission(task) {
  const admissions = task.events.filter(event => event.type === 'admitted');
  assert.equal(admissions.length, 1, 'recovery must not allocate a second budget reservation');
  assert.equal(task.requests[0].admittedSequence, admissions[0].id);
  assert.equal(task.payments[0].admittedSequence, admissions[0].id);
}

test('engine completes official x402 HTTP payment flow with a mock facilitator', async t => {
  const f = await fixture(t);
  const task = await run(f.openEngine(f.openBuyer()));
  assert.equal(task.status, 'completed');
  assert.deepEqual(f.http.map(request => request.status), [402, 200]);
  assert.equal(f.http[0].signatureHash, null);
  assert.ok(f.http[1].signatureHash);
  assert.equal(f.count(), 1);
  assert.equal(f.merchant.ledger().filter(row => row.state === 'settled').length, 1);
  const ledgerRow = f.merchant.ledger()[0];
  assert.match(ledgerRow.payer, /^0x[0-9a-fA-F]{40}$/);
  assert.match(ledgerRow.nonce, /^0x[0-9a-fA-F]{64}$/);
  assert.equal(ledgerRow.amount_micros, 1000);
  assert.equal(task.spentMicros, 1000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.metrics.duplicatePayments, 0);
  assert.equal(task.result.assets[0].symbol, 'BTC');
  assert.equal(task.requests[0].deliveryStatus, 'verified');
  const origin = f.lookup({ taskId:task.id, logicalId:task.requests[0].logicalId, paymentId:task.requests[0].logicalId });
  assert.equal(origin.validBefore > Math.floor(Date.now() / 1000), true);
  assert.equal(origin.amountMicros, 1000);
  assertSingleAdmission(task);
});

test('paid HTTP delivery requires data, signed receipt and its matching digest', async t => {
  let defect = 'missing_receipt';
  const f = await fixture(t, { alterPaidResponse: async response => {
    if (!defect) return response;
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    const body = await response.json();
    if (defect === 'missing_receipt') headers.delete('PAYMENT-RESPONSE');
    if (defect === 'missing_data') delete body.data;
    if (defect === 'altered_data') body.data.price += 1;
    return Response.json(body, { headers });
  } });
  const engine = f.openEngine(f.openBuyer());
  let task = await run(engine);
  assert.equal(task.requests[0].deliveryStatus, 'disputed');
  assert.equal(task.requests[0].deliveryEvidence.dataValid, true);
  assert.equal(task.requests[0].deliveryEvidence.receiptValid, false);
  assert.equal(task.result.assets.length, 0);
  for (const [mode, dataValid] of [['missing_data', false], ['altered_data', true]]) {
    defect = mode;
    task = await engine.recoverTask(task.id);
    assert.equal(task.requests[0].deliveryStatus, 'disputed');
    assert.equal(task.requests[0].deliveryEvidence.dataValid, dataValid);
    assert.equal(task.requests[0].deliveryEvidence.receiptValid, true);
    assert.equal(task.requests[0].deliveryEvidence.bindingValid, false);
    assert.equal(task.result.assets.length, 0);
  }
  defect = null;
  task = await engine.recoverTask(task.id);
  assert.equal(task.requests[0].deliveryStatus, 'verified');
  assert.equal(task.result.assets.length, 1);
  assert.equal(f.count(), 1);
  assert.equal(new Set(f.http.filter(r => r.signatureHash).map(r => r.signatureHash)).size, 1);
});

test('finality releases only the expired reservation and admits the next budget waiter', async t => {
  const calls = [];
  let finalized = false;
  const engine = createEngine({ stepDelayMs:0, allowUnsignedLiveMandates:true, autoReconcileIntervalMs:0,
    livePurchase:async input => {
      calls.push(input);
      if (input.asset === 'BTC') throw Object.assign(new Error('Payment outcome unknown'), { code:'PAYMENT_OUTCOME_UNKNOWN' });
      return { amountMicros:1000, transactionHash:`0x${input.asset === 'ETH' ? 'ee'.repeat(32) : 'aa'.repeat(32)}`,
        data:{ symbol:input.asset, unit:input.asset, price:1, change24h:0 } };
    },
    liveFinalityProbe:async () => finalized
      ? { outcome:'expired_unpaid', amountMicros:1000, used:false, validBefore:100, finalizedBlock:{ number:'3', timestamp:100 } }
      : { outcome:'unknown' },
  });
  t.after(() => engine.close());
  let task = await run(engine, { assets:['BTC','ETH','SOL'], budgetMicros:2000, scenario:'concurrent' });
  assert.equal(task.status, 'waiting_budget');
  assert.equal(task.reservedMicros, 1000);
  assert.equal(task.requests.find(r => r.asset === 'SOL').status, 'waiting_budget');
  await engine.reconcilePendingPayments();
  assert.equal(calls.some(c => c.asset === 'SOL'), false);
  finalized = true;
  await engine.reconcilePendingPayments();
  await engine.reconcilePendingPayments();
  task = engine.getTask(task.id);
  assert.equal(task.requests.find(r => r.asset === 'BTC').paymentStatus, 'expired_unpaid');
  assert.equal(task.requests.find(r => r.asset === 'SOL').status, 'completed');
  assert.equal(calls.filter(c => c.asset === 'SOL').length, 1);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.spentMicros, 2000);
  assert.equal(task.metrics.releasedReservationMicros, 1000);
});

for (const scenario of ['lost_response', 'timeout_after_payment']) {
  test(`engine recovers ${scenario} through identical x402 authorization with one settlement`, async t => {
    const f = await fixture(t);
    const task = await run(f.openEngine(f.openBuyer()), { scenario });
    assert.equal(task.status, 'completed');
    assert.equal(f.count(), 1, 'the facilitator must settle only the original payment');
    const signed = f.http.filter(request => request.signatureHash);
    assert.equal(signed.length, 2, 'recovery must actually return through merchant HTTP');
    assert.equal(signed[0].signatureHash, signed[1].signatureHash);
    assert.equal(signed[1].replayed, true);
    assert.equal(f.http.filter(request => request.status === 402).length, 1);
    assert.equal(task.spentMicros, 1000);
    assert.equal(task.reservedMicros, 0);
    assert.equal(task.metrics.paymentCount, 1);
    assert.equal(task.metrics.duplicatePayments, 0);
    assert.equal(task.requests[0].attempts, 2);
    assert.ok(task.events.some(event => event.type === 'recovery_success'));
    assertSingleAdmission(task);
  });
}

test('concurrent HTTP purchases cannot create signatures beyond the task budget', async t => {
  const f = await fixture(t);
  const task = await run(f.openEngine(f.openBuyer()), {
    scenario: 'concurrent', assets: ['BTC', 'ETH', 'SOL'], budgetMicros: 2000,
  });
  assert.equal(task.status, 'partial');
  assert.equal(f.count(), 2);
  assert.equal(f.http.filter(request => request.signatureHash).length, 2);
  assert.equal(new Set(f.http.map(request => request.path)).size, 2, 'the third request must be blocked before any quote or signing');
  assert.equal(task.spentMicros, 2000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(task.metrics.overspendMicros, 0);
  assert.equal(task.metrics.completedAssets, 2);
  assert.equal(task.metrics.blockedRequests, 1);
});

test('revocation permits the pre-admitted HTTP purchase and blocks all new purchases', async t => {
  const f = await fixture(t);
  const task = await run(f.openEngine(f.openBuyer(), { stepDelayMs: 20 }), {
    scenario: 'revoke_pending', assets: ['BTC', 'ETH', 'SOL'], budgetMicros: 3000,
  });
  assert.equal(task.status, 'revoked');
  assert.equal(f.count(), 1);
  assert.equal(f.http.filter(request => request.signatureHash).length, 1);
  assert.equal(task.metrics.postRevokeAdmissions, 0);
  assert.equal(task.metrics.lateSettlements, 1);
  assert.equal(task.metrics.completedAssets, 1);
  assert.equal(task.metrics.blockedRequests, 2);
  assert.equal(task.spentMicros, 1000);
  assertSingleAdmission(task);
});

test('revocation after settlement still permits same-signature recovery of paid data', async t => {
  let engine;
  let initial;
  let dropped = false;
  const f = await fixture(t, { dropSignedResponses: () => {
    if (dropped) return false;
    dropped = true;
    engine.revokeTask(initial.id);
    return true;
  } });
  engine = f.openEngine(f.openBuyer());
  initial = engine.createTask({ ...specification, assets: ['BTC', 'ETH'], budgetMicros: 2000 });
  const task = await engine.waitForTask(initial.id);
  assert.equal(task.status, 'revoked');
  assert.equal(task.metrics.completedAssets, 1, 'already paid data must still be recoverable after revocation');
  assert.equal(task.metrics.blockedRequests, 1);
  assert.equal(task.metrics.postRevokeAdmissions, 0);
  assert.equal(task.spentMicros, 1000);
  assert.equal(task.reservedMicros, 0);
  assert.equal(f.count(), 1);
  const signed = f.http.filter(request => request.signatureHash);
  assert.equal(signed.length, 2);
  assert.equal(signed[0].signatureHash, signed[1].signatureHash);
  assert.equal(signed[1].replayed, true);
  assertSingleAdmission(task);
});

test('unknown payment survives buyer and engine restart and recovers without new authorization', async t => {
  let dropResponses = true;
  const f = await fixture(t, { dropSignedResponses: () => dropResponses });
  const firstBuyer = f.openBuyer();
  const firstEngine = f.openEngine(firstBuyer, { persistent: true });
  const unknown = await run(firstEngine);
  assert.equal(unknown.requests[0].status, 'unknown');
  assert.equal(unknown.spentMicros, 0);
  assert.equal(unknown.reservedMicros, 1000);
  assert.equal(f.count(), 1, 'independent merchant settled despite all buyer responses being lost');
  assert.equal(f.http.filter(request => request.signatureHash).length, 2, 'automatic recovery is bounded');
  assert.equal(f.merchant.ledger()[0].state, 'settled');
  firstEngine.close();
  firstBuyer.close();

  dropResponses = false;
  const restartedEngine = f.openEngine(f.openBuyer(), { persistent: true });
  const restored = restartedEngine.getTask(unknown.id);
  assert.equal(restored.reservedMicros, 1000);
  const recovered = await restartedEngine.recoverTask(unknown.id);
  assert.equal(recovered.status, 'completed');
  assert.equal(recovered.spentMicros, 1000);
  assert.equal(recovered.reservedMicros, 0);
  assert.equal(f.count(), 1);
  const signed = f.http.filter(request => request.signatureHash);
  assert.equal(signed.length, 3);
  assert.equal(new Set(signed.map(request => request.signatureHash)).size, 1);
  assert.equal(f.http.filter(request => request.status === 402).length, 1);
  assert.equal(recovered.result.assets[0].symbol, 'BTC');
  assertSingleAdmission(recovered);
});

test('hourly workload pays 0.01 USDC through the hourly route with a deterministic nonce', async t => {
  const f = await fixture(t, { amount: '10000' });
  const task = await run(f.openEngine(f.openBuyer()), {
    workload: 'hours', hours: [144], assets: ['BTC'], budgetMicros: 10000, prompt: '购买一根小时 K 线。',
  });
  assert.equal(task.status, 'completed');
  assert.equal(task.payments.length, 1);
  assert.equal(task.payments[0].amountMicros, 10000);
  assert.match(task.payments[0].nonce, /^0x[0-9a-f]{64}$/);
  assert.equal(task.payments[0].nonce, deterministicNonce(task.id, task.requests[0].logicalId));
  assert.deepEqual(f.http.map(request => request.path), ['/market-data/hour/144', '/market-data/hour/144']);
  assert.deepEqual(f.http.map(request => request.status), [402, 200]);
  assert.equal(f.count(), 1);
});
