import 'dotenv/config';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createEngine } from '../server/engine.js';
import {
  LIVE_NETWORK, TEST_USDC, deriveAuthorization, getAdapterStatus, lookupAuthorization, purchaseLiveData,
} from '../server/adapters.js';
import { checkTestnet, probeAuthorization, publicWallet, verifyTestnetPayment } from '../server/chain.js';
import { createLiveMerchantApp } from '../server/live-merchant.js';
import {
  agentIdForMode, buildMandateTypedData, hashResources, normalizeMandateMessage, resourcesForTask,
} from '../server/mandate.js';
import { parseFaultRate, parseSeed } from './lib/statistics.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const has = name => process.argv.includes(`--${name}`);
const option = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const pay = has('pay');
const hours = has('hours');
const allScenarios = ['normal', 'lost_response', 'timeout_after_payment', 'duplicate', 'concurrent', 'revoke_pending'];
const scenarioFlag = option('scenario', null);
const requested = scenarioFlag ?? (hours ? 'normal' : 'all');
const scenarios = requested === 'all' ? allScenarios : requested.split(',').map(value => value.trim()).filter(Boolean);
if (scenarios.some(scenario => !allScenarios.includes(scenario))) {
  console.error(`未知场景。可用：${allScenarios.join(', ')}，或 all。`);
  process.exit(1);
}

let faultRate;
let seed;
try {
  faultRate = parseFaultRate(option('fault-rate', null));
  seed = parseSeed(option('seed', 7));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const out = option('out', `live-acceptance${hours ? '-hours' : ''}`);
if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(out)) {
  console.error('--out 须为小写字母、数字或连字符组成的文件名前缀。');
  process.exit(1);
}

const status = getAdapterStatus();
if (!status.x402.configured) {
  console.error(`测试网未配置：${status.x402.reason ?? '缺少 X402_PRIVATE_KEY / X402_PAY_TO。'}`);
  process.exit(1);
}
if (process.env.X402_ENABLED !== 'true') {
  console.error('X402_ENABLED 不是 true；真实链验收已停止。');
  process.exit(1);
}
const wallet = publicWallet();
if (!wallet) {
  console.error('无法从 X402_PRIVATE_KEY / X402_PAY_TO 解析付款与收款地址。');
  process.exit(1);
}
if (pay && !option('mandate', null) && !process.env.MANDATE_PRIVATE_KEY && !process.env.X402_PRIVATE_KEY) {
  console.error('真实模式需要签名 mandate：用 --mandate signed.json，或设置 MANDATE_PRIVATE_KEY（本地测试可用 X402_PRIVATE_KEY 代替）。签名方法见 README。');
  process.exit(1);
}

const PRICE = hours ? 10000 : 1000;
const TOTAL_UNITS = hours ? 24 : 3;
const expectedUnits = scenario => hours
  ? ({ normal: 24, lost_response: 24, timeout_after_payment: 24, duplicate: 24, concurrent: 12, revoke_pending: 5 })[scenario]
  : ({ normal: 3, lost_response: 3, timeout_after_payment: 3, duplicate: 3, concurrent: 2, revoke_pending: 1 })[scenario];
const budgetFor = scenario => hours
  ? (scenario === 'concurrent' ? 120000 : 240000)
  : (scenario === 'concurrent' ? 2000 : 5000);
const estimatedMicros = scenarios.reduce((sum, scenario) => sum + expectedUnits(scenario) * PRICE, 0);

console.log(JSON.stringify({
  wallet, workload: hours ? 'hours' : 'assets', scenarios,
  priceMicros: PRICE, estimatedMicros, estimatedUSDC: (estimatedMicros / 1_000_000).toFixed(6),
  faultRate, seed, pays: pay,
}, null, 2));
if (!pay) {
  console.log('这是试运行，没有发送任何付款。确认后加 --pay 执行。');
  process.exit(0);
}

async function merchantHealthy(url) {
  try {
    const response = await fetch(new URL('/health', url), { signal: AbortSignal.timeout(1500), redirect: 'error' });
    return response.ok;
  } catch { return false; }
}

const merchantUrl = new URL(process.env.X402_MERCHANT_URL || 'http://127.0.0.1:4022');
let merchant = null;
let merchantServer = null;
if (!(await merchantHealthy(merchantUrl))) {
  if (!['127.0.0.1', 'localhost'].includes(merchantUrl.hostname)) {
    console.error(`商户 ${merchantUrl.href} 不可用；脚本只会在本机启动商户。`);
    process.exit(1);
  }
  merchant = await createLiveMerchantApp();
  const port = Number(merchantUrl.port || process.env.X402_MERCHANT_PORT || 4022);
  merchantServer = merchant.app.listen(port, '127.0.0.1');
  const start = Date.now();
  while (!(await merchantHealthy(merchantUrl))) {
    if (Date.now() - start > 15000) {
      merchantServer.close();
      merchant.close();
      console.error('商户未能在 15 秒内就绪。');
      process.exit(1);
    }
    await delay(300);
  }
  console.log(`已启动本机商户：${merchantUrl.href}`);
} else {
  console.log(`复用已运行的商户：${merchantUrl.href}`);
}

const preflight = await checkTestnet();
if (!preflight.ready) {
  console.error('预检未通过；不会发送付款。');
  console.error(JSON.stringify(preflight, null, 2));
  if (merchantServer) merchantServer.close();
  if (merchant) merchant.close();
  process.exit(1);
}
console.log(`预检通过：付款余额 ${preflight.checks.chain.balanceMicros} micros，商户 payTo=${preflight.checks.merchant.payTo}。`);

const engine = createEngine({
  dbPath: ':memory:',
  stepDelayMs: 50,
  livePurchase: purchaseLiveData,
  liveProbe: async input => {
    let authorization;
    try {
      authorization = lookupAuthorization(input);
    } catch (error) {
      if (!['AUTHORIZATION_NOT_FOUND', 'AUTHORIZATION_INVALID'].includes(error.code)) throw error;
      authorization = deriveAuthorization(input);
    }
    return probeAuthorization({ payer: authorization.payer, nonce: authorization.nonce });
  },
});

const mandatePath = option('mandate', null);
let mandateId;
if (mandatePath) {
  const envelope = JSON.parse(readFileSync(path.resolve(mandatePath), 'utf8'));
  await engine.registerMandate(envelope);
  mandateId = envelope.mandate?.mandateId;
  if (!mandateId) {
    console.error('--mandate 文件缺少 mandate.mandateId。');
    engine.close();
    process.exit(1);
  }
  console.log(`已导入签名 mandate：${mandateId}`);
} else if (process.env.MANDATE_PRIVATE_KEY || process.env.X402_PRIVATE_KEY) {
  // Local acceptance convenience: if no separate principal key is configured,
  // the payer key signs the mandate. Production should use a separate principal.
  const key = process.env.MANDATE_PRIVATE_KEY || process.env.X402_PRIVATE_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    console.error('MANDATE_PRIVATE_KEY 须为 0x 开头的 32 字节十六进制。');
    engine.close();
    process.exit(1);
  }
  const signer = privateKeyToAccount(key);
  const units = hours
    ? Array.from({ length: 24 }, (_, index) => `BTC:${144 + index}`)
    : ['BTC', 'ETH', 'SOL'];
  const allowedResources = resourcesForTask({ workload: hours ? 'hours' : 'assets', units });
  const nowSeconds = Math.floor(Date.now() / 1000);
  const draftId = option('mandate-id', `live-acceptance-${nowSeconds}`);
  const draft = {
    mandateId: draftId,
    principal: signer.address,
    agentId: agentIdForMode('scripted'),
    allowedResourcesHash: hashResources(allowedResources),
    payTo: wallet.payTo,
    network: LIVE_NETWORK,
    asset: TEST_USDC,
    perCallCapMicros: PRICE,
    taskCapMicros: hours ? 240000 : 5000,
    dailyCapMicros: 100000000,
    validAfter: nowSeconds - 60,
    validBefore: nowSeconds + 7 * 24 * 60 * 60,
    nonce: keccak256(stringToHex(`${draftId}:${nowSeconds}:${randomUUID()}`)),
    revocationEpoch: 0,
  };
  const { mandate, allowedResources: canonical } = normalizeMandateMessage(draft, allowedResources);
  const signature = await signer.signTypedData(buildMandateTypedData(mandate));
  await engine.registerMandate({ mandate, allowedResources: canonical, signature });
  mandateId = mandate.mandateId;
  console.log(`已用 ${process.env.MANDATE_PRIVATE_KEY ? 'MANDATE_PRIVATE_KEY' : 'X402_PRIVATE_KEY（本地回退）'} 生成并注册签名 mandate：${mandateId}`);
} else {
  console.error('真实模式需要签名 mandate：用 --mandate signed.json，或设置 MANDATE_PRIVATE_KEY 让脚本自动生成。签名方法见 README。');
  engine.close();
  process.exit(1);
}

function checksFor(scenario, task, verification) {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail });
  const units = expectedUnits(scenario);
  add('all payments verified by RPC Transfer log', verification.length === task.payments.length && verification.every(item => item.verified),
    `${verification.filter(item => item.verified).length}/${task.payments.length} verified`);
  add('no duplicate settlement', task.metrics.duplicatePayments === 0, `${task.metrics.duplicatePayments} duplicate(s)`);
  add('no overspend', task.metrics.overspendMicros === 0, `${task.metrics.overspendMicros} micros`);
  add('no unknown payment remains', task.metrics.unknownPayments === 0, `${task.metrics.unknownPayments} unknown`);
  add(`${units} unit(s) paid exactly once`, task.metrics.paymentCount === units, `${task.metrics.paymentCount} payment(s)`);
  add(`${units} unit(s) delivered`, task.metrics.completedUnits === units, `${task.metrics.completedUnits}/${units}`);
  if (scenario === 'lost_response' || scenario === 'timeout_after_payment') {
    add('original authorization recovered', task.metrics.recoverySuccesses >= 1, `${task.metrics.recoverySuccesses} recovery success(es)`);
  }
  if (scenario === 'revoke_pending') {
    add('no admission after revocation', task.metrics.postRevokeAdmissions === 0, `${task.metrics.postRevokeAdmissions} post-revoke admission(s)`);
  }
  if (scenario === 'concurrent') {
    add('partial completion is the budget decision', task.status === 'partial', `status=${task.status}`);
  } else if (scenario === 'revoke_pending') {
    add('task stopped by revocation', ['revoked', 'partial', 'completed'].includes(task.status), `status=${task.status}`);
  } else {
    add('task completed', task.status === 'completed', `status=${task.status}`);
  }
  return checks;
}

const results = [];
try {
  for (const scenario of scenarios) {
    const startedAt = new Date().toISOString();
    const input = {
      prompt: hours ? '购买最后 24 根 BTC-USD 小时 K 线并总结。' : '获取 BTC、ETH、SOL 的合成市场数据并比较。',
      assets: hours ? ['BTC'] : ['BTC', 'ETH', 'SOL'],
      workload: hours ? 'hours' : 'assets',
      budgetMicros: budgetFor(scenario),
      scenario,
      strategy: 'controlled',
      agentMode: 'scripted',
      settlementMode: 'base-sepolia',
      mandateId,
      ...(faultRate === null ? {} : { faultRate, faultSeed: seed }),
    };
    let task = await engine.waitForTask(engine.createTask(input).id);
    if (task.metrics.unknownPayments > 0 && task.status !== 'queued' && task.status !== 'running') {
      try { task = await engine.recoverTask(task.id); }
      catch (error) { console.error(`${scenario} 恢复失败：${error.message}`); }
    }
    const verification = [];
    for (const payment of task.payments) {
      if (!payment.transactionHash) continue;
      try {
        const evidence = await verifyTestnetPayment({
          transactionHash: payment.transactionHash,
          payer: wallet.payer,
          payTo: wallet.payTo,
          amountMicros: payment.amountMicros,
        });
        verification.push({ paymentId: payment.id, ...evidence });
      } catch (error) {
        verification.push({ paymentId: payment.id, verified: false, error: error.message });
      }
    }
    const checks = checksFor(scenario, task, verification);
    const result = {
      scenario,
      startedAt,
      finishedAt: new Date().toISOString(),
      taskId: task.id,
      status: task.status,
      metrics: task.metrics,
      payments: task.payments.map(payment => ({
        id: payment.id, amountMicros: payment.amountMicros,
        transactionHash: payment.transactionHash, nonce: payment.nonce,
      })),
      verification,
      checks,
      passed: checks.every(check => check.pass),
    };
    results.push(result);
    console.log(`${scenario}: status=${task.status}, payments=${task.metrics.paymentCount}, ` +
      `duplicates=${task.metrics.duplicatePayments}, unknown=${task.metrics.unknownPayments}, ` +
      `verified=${verification.filter(item => item.verified).length}/${task.payments.length}, ` +
      `pass=${result.passed}`);
  }
} finally {
  engine.close();
  if (merchantServer) await new Promise(resolve => merchantServer.close(resolve));
  if (merchant) merchant.close();
}

const passed = results.every(result => result.passed);
const actualMicros = results.reduce((sum, result) => sum + (result.metrics.settledMicros || 0), 0);
const report = {
  _中文说明: '本文件记录 Base Sepolia 真实 x402 验收。字段使用英文以保持程序兼容；请结合 reports/README.md 区分运行时结果、后续对账和模拟证据。',
  generatedAt: new Date().toISOString(),
  network: 'eip155:84532',
  wallet,
  workload: hours ? 'hours' : 'assets',
  config: { scenarios, faultRate, seed, priceMicros: PRICE, estimatedMicros },
  actualMicros,
  passed,
  results,
};
const directory = path.join(root, 'reports');
mkdirSync(directory, { recursive: true });
writeFileSync(path.join(directory, `${out}.json`), JSON.stringify(report, null, 2));
console.table(results.map(result => ({
  scenario: result.scenario, status: result.status,
  payments: result.metrics.paymentCount, duplicates: result.metrics.duplicatePayments,
  overspend: result.metrics.overspendMicros, unknown: result.metrics.unknownPayments,
  recovery: result.metrics.recoverySuccesses,
  verified: `${result.verification.filter(item => item.verified).length}/${result.payments.length}`,
  pass: result.passed,
})));
console.log(`实际结算 ${actualMicros} micros（${(actualMicros / 1_000_000).toFixed(6)} USDC）；证据已写入 reports/${out}.json。`);
if (!passed) process.exitCode = 1;
