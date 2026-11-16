import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { privateKeyToAccount } from 'viem/accounts';
import { createEngine } from '../server/engine.js';
import { createLiveMerchantApp } from '../server/live-merchant.js';
import { scanTransfers } from '../server/chain.js';
import { deriveAuthorization, deterministicNonce, LIVE_NETWORK } from '../server/adapters.js';

const PAYER = `0x${'33'.repeat(20)}`;
const PAY_TO = `0x${'22'.repeat(20)}`;
const TX = `0x${'ab'.repeat(32)}`;

test('scanTransfers chunks a bounded window and maps Transfer logs', async () => {
  const calls = [];
  const client = {
    getChainId: async () => 84532,
    getBlockNumber: async () => 1000n,
    getLogs: async ({ fromBlock, toBlock }) => {
      calls.push([fromBlock.toString(), toBlock.toString()]);
      if (fromBlock !== 400n) return [];
      return [{ transactionHash: TX, blockNumber: 500n, logIndex: 2, args: { from: PAYER, to: PAY_TO, value: 1000n } }];
    },
  };
  const transfers = await scanTransfers({ payer: PAYER, payTo: PAY_TO, fromBlock: 0n, toBlock: 1000n, chunkSize: 200, maxChunks: 10, client });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[0], ['0', '199']);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].transactionHash, TX);
  assert.equal(transfers[0].amountMicros, '1000');
  assert.equal(transfers[0].blockNumber, '500');
});

test('scanTransfers rejects a range larger than maxChunks', async () => {
  const client = { getChainId: async () => 84532, getBlockNumber: async () => 10000n, getLogs: async () => [] };
  await assert.rejects(() => scanTransfers({ payer: PAYER, payTo: PAY_TO, fromBlock: 0n, chunkSize: 200, maxChunks: 2, client }), /超过 maxChunks/);
});

test('deriveAuthorization rebuilds the deterministic payer and nonce without the local database', () => {
  const env = { X402_PRIVATE_KEY: `0x${'11'.repeat(32)}` };
  const authorization = deriveAuthorization({ taskId: 'task', logicalId: 'logical', paymentId: 'payment', env });
  assert.equal(authorization.nonce, deterministicNonce('task', 'payment'));
  assert.equal(authorization.payer, privateKeyToAccount(env.X402_PRIVATE_KEY).address);
  assert.equal(authorization.state, 'derived');
  const again = deriveAuthorization({ taskId: 'task', logicalId: 'logical', paymentId: 'payment', env });
  assert.equal(authorization.paymentId, again.paymentId);
  const other = deriveAuthorization({ taskId: 'task', logicalId: 'logical', paymentId: 'other', env });
  assert.notEqual(authorization.paymentId, other.paymentId);
});

test('reconcileTask probes unknown live requests and records the on-chain settlement', async t => {
  const engine = createEngine({
    stepDelayMs: 1,
    allowUnsignedLiveMandates: true,
    livePurchase: async () => {
      throw Object.assign(new Error('payment outcome unknown'), { code: 'PAYMENT_OUTCOME_UNKNOWN', preserveReservation: true });
    },
    liveProbe: async () => ({ used: true, transactionHash: TX }),
  });
  t.after(() => engine.close());
  const created = engine.createTask({
    prompt: '获取 BTC 数据', assets: ['BTC'], budgetMicros: 1000,
    strategy: 'controlled', scenario: 'normal', agentMode: 'scripted', settlementMode: 'base-sepolia',
  });
  const finished = await engine.waitForTask(created.id);
  assert.equal(finished.requests[0].status, 'unknown');
  assert.equal(finished.reservedMicros, 1000);
  const reconciled = await engine.reconcileTask(created.id);
  assert.equal(reconciled.requests[0].probeUsed, true);
  assert.equal(reconciled.requests[0].probeTransactionHash, TX);
  assert.equal(reconciled.reservedMicros, 1000, 'settlement discovery without delivery must not release the reservation');
  assert.ok(reconciled.events.some(event => event.type === 'onchain_settlement_discovered'));
  assert.ok(reconciled.events.some(event => event.type === 'chain_reconciliation'));
});

test('merchant reconcilePending settles a pending row from on-chain authorization evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agentpay-merchant-reconcile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'merchant.sqlite');
  const facilitatorClient = {
    getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: LIVE_NETWORK }], extensions: [], signers: {} }),
    verify: async () => ({ isValid: true, payer: PAYER }),
    settle: async () => ({ success: true, transaction: TX, network: LIVE_NETWORK, payer: PAYER }),
  };
  const first = await createLiveMerchantApp({ payTo: PAY_TO, dbPath, facilitatorClient });
  first.close();

  const db = new DatabaseSync(dbPath);
  db.prepare('INSERT INTO settlements(payment_id,fingerprint,path,state,body,payer,nonce,amount_micros) VALUES(?,?,?,?,?,?,?,?)')
    .run('pay_pending', 'fp-1', '/market-data/BTC', 'pending', JSON.stringify({ data: { symbol: 'BTC' } }), PAYER, `0x${'44'.repeat(32)}`, 1000);
  db.prepare('INSERT INTO settlements(payment_id,fingerprint,path,state,body,payer,nonce,amount_micros) VALUES(?,?,?,?,?,?,?,?)')
    .run('pay_no_auth', 'fp-2', '/market-data/BTC', 'pending', JSON.stringify({ data: { symbol: 'BTC' } }), null, null, 1000);
  db.close();

  const second = await createLiveMerchantApp({
    payTo: PAY_TO, dbPath, facilitatorClient,
    probe: async ({ nonce }) => ({ used: nonce === `0x${'44'.repeat(32)}`, transactionHash: TX }),
    verify: async ({ transactionHash, payer, payTo, amountMicros }) => {
      assert.equal(transactionHash, TX);
      assert.equal(payer, PAYER);
      assert.equal(payTo, PAY_TO);
      assert.equal(amountMicros, 1000);
      return { verified: true };
    },
  });
  t.after(() => second.close());
  const result = await second.reconcilePending();
  const reconciled = result.results.find(item => item.paymentId === 'pay_pending');
  assert.equal(reconciled.status, 'reconciled');
  assert.equal(reconciled.verified, true);
  assert.equal(result.results.find(item => item.paymentId === 'pay_no_auth').status, 'missing_authorization');
  assert.equal(result.pendingRemaining, 1);
  const ledger = second.ledger();
  const row = ledger.find(item => item.payment_id === 'pay_pending');
  assert.equal(row.state, 'settled');
  assert.equal(JSON.parse(row.receipt).transaction, TX);
  assert.equal(ledger.find(item => item.payment_id === 'pay_no_auth').state, 'pending');
});
