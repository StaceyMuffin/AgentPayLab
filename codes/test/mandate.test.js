import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { createEngine } from '../server/engine.js';
import { LIVE_NETWORK, TEST_USDC } from '../server/adapters.js';
import {
  SIMULATED_ASSET, SIMULATED_NETWORK, ZERO_ADDRESS, buildMandateTypedData,
  buildRevocationTypedData, hashResources,
} from '../server/mandate.js';

const PRINCIPAL_KEY = `0x${'41'.repeat(32)}`;
const OTHER_KEY = `0x${'42'.repeat(32)}`;
const PAY_TO = `0x${'52'.repeat(20)}`;
const principal = privateKeyToAccount(PRINCIPAL_KEY);
const other = privateKeyToAccount(OTHER_KEY);
let sequence = 0;

async function signedMandate(overrides = {}, signer = principal) {
  const now = Math.floor(Date.now() / 1000);
  const allowedResources = overrides.allowedResources || ['market-data/BTC', 'market-data/ETH', 'market-data/SOL'];
  const mandate = {
    mandateId: overrides.mandateId || `test-mandate-${++sequence}`,
    principal: overrides.principal || principal.address,
    agentId: 'agentpay:scripted',
    allowedResourcesHash: hashResources(allowedResources),
    payTo: ZERO_ADDRESS,
    network: SIMULATED_NETWORK,
    asset: SIMULATED_ASSET,
    perCallCapMicros: 1000,
    taskCapMicros: 5000,
    dailyCapMicros: 10000,
    validAfter: now - 10,
    validBefore: now + 3600,
    nonce: `0x${(++sequence).toString(16).padStart(64, '0')}`,
    revocationEpoch: 0,
    ...overrides,
  };
  delete mandate.allowedResources;
  return { mandate, allowedResources, signature: await signer.signTypedData(buildMandateTypedData(mandate)) };
}

async function signedRevocation(envelope, epoch = 1, signer = principal) {
  const revocation = {
    mandateId: envelope.mandate.mandateId,
    principal: envelope.mandate.principal,
    nonce: envelope.mandate.nonce,
    revocationEpoch: epoch,
    revokedAt: Math.floor(Date.now() / 1000),
  };
  return { revocation, signature: await signer.signTypedData(buildRevocationTypedData(revocation)) };
}

test('verified EIP-712 mandate binds principal, agent and hash through task, request and payment', async t => {
  const engine = createEngine({ stepDelayMs: 0 });
  t.after(() => engine.close());
  const envelope = await signedMandate();
  const registered = await engine.registerMandate(envelope);
  assert.equal(registered.verified, true);
  assert.equal(registered.principal, principal.address);
  const created = engine.createTask({ assets: ['BTC'], budgetMicros: 1000, mandateId: registered.id });
  const task = await engine.waitForTask(created.id);
  assert.equal(task.status, 'completed');
  assert.equal(task.authorization.type, 'eip712');
  assert.equal(task.authorization.verified, true);
  assert.equal(task.authorization.principal, principal.address);
  assert.equal(task.requests[0].mandateHash, registered.mandateHash);
  assert.equal(task.payments[0].mandateHash, registered.mandateHash);
  assert.equal(task.requests[0].agentId, 'agentpay:scripted');
  assert.throws(() => engine.createTask({ assets: ['BTC'], budgetMicros: 1000, mandateId: registered.id, strategy: 'baseline' }), /完整任务控制器/);
});

test('tampering signed fields or resource list is rejected at registration', async t => {
  const engine = createEngine();
  t.after(() => engine.close());
  const envelope = await signedMandate();
  await assert.rejects(engine.registerMandate({ ...envelope, mandate: { ...envelope.mandate, taskCapMicros: 4000 } }), /签名/);
  await assert.rejects(engine.registerMandate({ ...envelope, allowedResources: ['market-data/BTC'] }), /allowedResourcesHash/);
  const wrongSigner = await signedMandate({ principal: principal.address }, other);
  await assert.rejects(engine.registerMandate(wrongSigner), /签名/);
});

test('signed scope, agent, validity and cap checks fail before any payment adapter call', async t => {
  let calls = 0;
  const env = { X402_PAY_TO: PAY_TO };
  const engine = createEngine({ env, livePurchase: async () => { calls++; throw new Error('must not run'); } });
  t.after(() => engine.close());
  const live = await signedMandate({
    mandateId: 'live-limited', allowedResources: ['market-data/BTC'], payTo: PAY_TO,
    network: LIVE_NETWORK, asset: TEST_USDC, taskCapMicros: 1000, dailyCapMicros: 1000,
  });
  await engine.registerMandate(live);
  assert.throws(() => engine.createTask({ assets: ['BTC'], budgetMicros: 2000, settlementMode: 'base-sepolia', mandateId: 'live-limited' }), /任务上限/);
  assert.throws(() => engine.createTask({ assets: ['ETH'], budgetMicros: 1000, settlementMode: 'base-sepolia', mandateId: 'live-limited' }), /授权范围/);
  assert.equal(calls, 0);
  const future = await signedMandate({ validAfter: Math.floor(Date.now() / 1000) + 600, validBefore: Math.floor(Date.now() / 1000) + 1200 });
  await engine.registerMandate(future);
  assert.throws(() => engine.createTask({ assets: ['BTC'], budgetMicros: 1000, mandateId: future.mandate.mandateId }), /尚未生效/);
});

test('live settlement requires a verified signed mandate outside the explicit test escape hatch', () => {
  const engine = createEngine({ livePurchase: async () => ({}) });
  try {
    assert.throws(() => engine.createTask({ assets: ['BTC'], budgetMicros: 1000, settlementMode: 'base-sepolia' }), /必须先导入/);
  } finally { engine.close(); }
});

test('principal-signed revocation blocks later task creation and cannot be replayed or forged', async t => {
  const engine = createEngine();
  t.after(() => engine.close());
  const envelope = await signedMandate();
  await engine.registerMandate(envelope);
  const forgeTarget = await signedMandate();
  await engine.registerMandate(forgeTarget);
  const forged = await signedRevocation(forgeTarget, 1, other);
  await assert.rejects(engine.revokeMandate(forgeTarget.mandate.mandateId, forged), /签名/);
  const revocation = await signedRevocation(envelope);
  const revoked = await engine.revokeMandate(envelope.mandate.mandateId, revocation);
  assert.ok(revoked.revokedAt);
  assert.throws(() => engine.createTask({ assets: ['BTC'], budgetMicros: 1000, mandateId: revoked.id }), /已经撤销/);
  assert.deepEqual(await engine.revokeMandate(revoked.id, revocation), revoked, 'repeated endpoint calls are idempotent');
});

test('mandate verification and revocation survive a database restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-mandate-'));
  const dbPath = join(dir, 'lab.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envelope = await signedMandate();
  const first = createEngine({ dbPath });
  await first.registerMandate(envelope);
  first.close();
  const second = createEngine({ dbPath, stepDelayMs: 0 });
  const task = await second.waitForTask(second.createTask({ assets: ['BTC'], budgetMicros: 1000, mandateId: envelope.mandate.mandateId }).id);
  assert.equal(task.authorization.verified, true);
  await second.revokeMandate(envelope.mandate.mandateId, await signedRevocation(envelope));
  second.close();
  const third = createEngine({ dbPath });
  t.after(() => third.close());
  assert.ok(third.getMandate(envelope.mandate.mandateId).revokedAt);
});
