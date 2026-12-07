// Local-only audit example for the presentation. Public test keys; no live payments.
import { privateKeyToAccount } from 'viem/accounts';
import { createEngine } from '../server/engine.js';
import { createApp } from '../server/index.js';
import { buildMandateTypedData, hashResources, ZERO_ADDRESS, SIMULATED_ASSET, SIMULATED_NETWORK } from '../server/mandate.js';

const accounts = ['61', '62', '63'].map(byte => privateKeyToAccount(`0x${byte.repeat(32)}`));
const engine = createEngine({ stepDelayMs: 0, autoReconcileIntervalMs: 0 });
let nonce = 0;
async function grant(id, signer, delegate, parent, cap) {
  const now = Math.floor(Date.now() / 1000);
  const allowedResources = ['market-data/BTC', 'market-data/ETH', 'market-data/SOL'];
  const mandate = {
    mandateId: id, principal: signer.address, agentId: 'agentpay:scripted',
    allowedResourcesHash: hashResources(allowedResources), payTo: ZERO_ADDRESS,
    network: SIMULATED_NETWORK, asset: SIMULATED_ASSET,
    perCallCapMicros: 1000, taskCapMicros: cap, dailyCapMicros: 10000,
    validAfter: parent?.validAfter ?? now - 60, validBefore: parent?.validBefore ?? now + 86400,
    nonce: `0x${(++nonce).toString(16).padStart(64, '0')}`, revocationEpoch: 0,
    version: 2, delegate: delegate.address,
    parentId: parent?.id ?? '', parentHash: parent?.mandateHash ?? `0x${'0'.repeat(64)}`,
  };
  return engine.registerMandate({ mandate, allowedResources, signature: await signer.signTypedData(buildMandateTypedData(mandate)) });
}

try {
  const root = await grant('root', accounts[0], accounts[1], null, 5000);
  const supervisor = await grant('supervisor', accounts[1], accounts[2], root, 5000);
  await grant('worker-a', accounts[2], accounts[2], supervisor, 3000);
  await grant('worker-b', accounts[2], accounts[2], supervisor, 2000);
  const b = engine.createTask({ mandateId: 'worker-b', assets: ['BTC', 'ETH'], budgetMicros: 2000, scenario: 'normal', prompt: 'Get BTC and ETH market snapshots.' });
  await engine.waitForTask(b.id);
  const a = engine.createTask({ mandateId: 'worker-a', assets: ['BTC', 'ETH', 'SOL'], budgetMicros: 3000, scenario: 'stress_partial_response', prompt: 'Get BTC, ETH and SOL market snapshots.' });
  await engine.waitForTask(a.id);
  const task = engine.getTask(a.id);
  if (task.metrics.paymentCount !== 3 || task.metrics.completedUnits !== 2 || engine.getMandate('root').budget.spentMicros !== 5000) {
    throw new Error('The audit demo did not produce the expected simulated outcome.');
  }
  const app = createApp({
    engine,
    adapterStatus: () => ({ bailian: { configured: false, model: 'Qwen' }, x402: { configured: false, reason: 'Local audit demo. Live payments are disabled.' } }),
    walletInfo: () => ({}),
    preflight: async () => { throw new Error('This demo uses local simulation only.'); },
  });
  const server = app.listen(Number(process.env.PORT || 4388), '127.0.0.1', () => {
    console.log(`English audit demo: http://127.0.0.1:${server.address().port}/#workspace`);
    console.log(`Select Incomplete data in Recent tasks. Task A: ${a.id}`);
    console.log('Local simulation only. State is kept in memory and cleared on exit.');
  });
  server.on('error', error => { console.error(error.message); engine.close(); process.exitCode = 1; });
  const close = () => server.close(() => { engine.close(); process.exit(0); });
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
} catch (error) {
  engine.close();
  throw error;
}
