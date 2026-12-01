import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, validateTask } from '../server/index.js';

const adapterStatus = () => ({ bailian:{configured:false,model:'qwen-plus'},openai:{configured:false,model:'gpt-4.1-mini'},x402:{configured:false,network:'eip155:84532',reason:'测试网尚未配置。'} });
const fixture = {id:'task-example',prompt:'数据分析',status:'completed',strategy:'controlled',scenario:'normal',settlementMode:'simulated',budgetMicros:5000,spentMicros:3000,metrics:{paymentCount:3,duplicatePayments:0}};
const feeFixture = { taskId: fixture.id, serviceFees: { currency: 'USDC', spentMicros: 3000 }, modelCalls: [], networkFees: [] };

test('reject malformed budgets, duplicate assets and unconfigured external execution', () => {
  for (const budgetMicros of [-1,1.5,NaN,'1000',1000001]) assert.throws(() => validateTask({budgetMicros}));
  assert.throws(() => validateTask({assets:['BTC','BTC']}));
  assert.throws(() => validateTask({assets:['DOGE']}));
  assert.throws(() => validateTask({agentMode:'openai'},{adapters:adapterStatus()}),/OPENAI/);
  assert.throws(() => validateTask({agentMode:'bailian'},{adapters:adapterStatus()}),/DASHSCOPE_API_KEY/);
  assert.throws(() => validateTask({settlementMode:'base-sepolia'},{adapters:adapterStatus()}),/尚未配置/);
  const configured = {bailian:{configured:true},openai:{configured:true},x402:{configured:true}};
  assert.equal(validateTask({agentMode:'bailian'},{adapters:configured}).agentMode,'bailian');
  assert.equal(validateTask({settlementMode:'base-sepolia',scenario:'duplicate'},{adapters:configured}).scenario,'duplicate');
  assert.throws(() => validateTask({settlementMode:'base-sepolia',strategy:'baseline'},{adapters:configured}),/仅支持/);
  assert.equal(validateTask({budgetMicros:0}).budgetMicros,0);
  assert.equal(validateTask({faultRate:0.5,faultSeed:7}).faultRate,0.5);
  assert.throws(() => validateTask({faultRate:2}),/故障比例/);
  assert.throws(() => validateTask({faultSeed:-1}),/故障种子/);
  assert.equal(validateTask({agentMode:'openai',settlementMode:'base-sepolia'},{comparison:true,adapters:adapterStatus()}).settlementMode,'simulated');
});

test('HTTP API serves structured errors, protects mutation origin, and exports real task data', async t => {
  let creates = 0;
  const engine = {listTasks:()=>[fixture],getTask:id=>id===fixture.id?fixture:null,getTaskFees:()=>feeFixture,createTask:input=>{creates++;return {...fixture,...input};},listComparisons:()=>[],revokeTask:()=>fixture,reconcileTask:()=>fixture,runComparison:async()=>({runs:[]})};
  const server = createApp({engine,adapterStatus}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  let response = await fetch(`${base}/api/config`);
  assert.equal(response.status,200);
  assert.equal((await response.json()).priceMicros,1000);
  response = await fetch(`${base}/api/tasks/missing`); assert.equal(response.status,404);
  const reboundStatus = await new Promise((resolve,reject) => {
    const request = httpRequest(`${base}/api/config`,{headers:{Host:'rebound.example'}},res=>{res.resume();resolve(res.statusCode);});
    request.on('error',reject); request.end();
  });
  assert.equal(reboundStatus,403);
  response = await fetch(`${base}/api/tasks`,{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:'{}'});
  assert.equal(response.status,403); assert.equal(creates,0);
  response = await fetch(`${base}/api/tasks`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({budgetMicros:1.5})});
  assert.equal(response.status,400); assert.equal(creates,0);
  response = await fetch(`${base}/api/tasks`,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'});
  assert.equal(response.status,201); assert.equal(creates,1);
  response = await fetch(`${base}/api/tasks/${fixture.id}/export?format=csv`);
  assert.match(response.headers.get('content-disposition'),/attachment/);
  assert.match(await response.text(),/"paymentCount"/);
  response = await fetch(`${base}/api/tasks/${fixture.id}/export`);
  const exported = await response.json();
  assert.equal(exported.spentMicros,3000);
  assert.deepEqual(exported.fees, feeFixture);
  response = await fetch(`${base}/api/tasks/${fixture.id}/fees`);
  assert.deepEqual(await response.json(), feeFixture);
});

const TX_A = `0x${'ab'.repeat(32)}`;
const TX_B = `0x${'cd'.repeat(32)}`;
const OLD_PAYER = `0x${'12'.repeat(20)}`;
const OLD_PAY_TO = `0x${'23'.repeat(20)}`;
const CURRENT_WALLET = { payer: `0x${'34'.repeat(20)}`, payTo: `0x${'45'.repeat(20)}` };
const liveTask = () => ({
  ...fixture, settlementMode: 'base-sepolia',
  payments: [{ id: 'payment-a', transactionHash: TX_A, amountMicros: 1000 }],
  requests: [{ id: 'request-a', status: 'completed' }], events: [],
});

async function chainApi(t, { task = liveTask(), verifyPayment, recoverTask, walletInfo = () => CURRENT_WALLET } = {}) {
  const evidenceDir = mkdtempSync(join(tmpdir(), 'agentpay-chain-http-'));
  const state = { task: structuredClone(task) };
  const calls = [];
  const engine = {
    getTask: id => id === state.task.id ? structuredClone(state.task) : null,
    recordNetworkFees: () => {},
    recoverTask: async id => recoverTask ? recoverTask(id) : structuredClone(state.task),
  };
  const verify = async input => {
    calls.push(input);
    return verifyPayment ? verifyPayment(input) : { ...input, verified: true, logIndex: 1, evidence: 'rpc_transfer_log' };
  };
  const server = createApp({ engine, adapterStatus, verifyPayment: verify, walletInfo, evidenceDir }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(evidenceDir, { recursive: true, force: true }); });
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const endpoint = suffix => `${baseURL}/api/tasks/${state.task.id}/${suffix}`;
  return { state, calls, endpoint, baseURL };
}

test('chain verification rejects running and queued tasks before any RPC verification', async t => {
  const api = await chainApi(t);
  for (const status of ['queued', 'running']) {
    api.state.task.status = status;
    const response = await fetch(api.endpoint('verify-chain'), { method: 'POST' });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /等待任务或恢复结束/);
  }
  assert.equal(api.calls.length, 0);
});

test('saved chain evidence becomes stale when current task payments change', async t => {
  const api = await chainApi(t);
  let response = await fetch(api.endpoint('verify-chain'), { method: 'POST' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).verified, true);
  let evidence = await (await fetch(api.endpoint('chain-evidence'))).json();
  assert.equal(evidence.verified, true);
  assert.equal(evidence.stale, false);
  api.state.task.payments.push({ id: 'payment-b', transactionHash: TX_B, amountMicros: 1000 });
  evidence = await (await fetch(api.endpoint('chain-evidence'))).json();
  assert.equal(evidence.stale, true);
  assert.equal(evidence.verified, false);
  assert.equal(api.calls.length, 1, 'reading cached evidence does not make additional RPC calls');
});

test('task changes during chain verification invalidate the completed evidence snapshot', async t => {
  let api;
  api = await chainApi(t, { verifyPayment: async input => {
    api.state.task.requests.push({ id: 'request-b', status: 'unknown' });
    return { ...input, verified: true, logIndex: 1 };
  } });
  const response = await fetch(api.endpoint('verify-chain'), { method: 'POST' });
  const evidence = await response.json();
  assert.equal(evidence.payments[0].verified, true);
  assert.equal(evidence.stale, true);
  assert.equal(evidence.verified, false);
  assert.equal((await (await fetch(api.endpoint('chain-evidence'))).json()).verified, false);
});

test('one chain Transfer cannot verify multiple distinct payment records', async t => {
  const task = liveTask();
  task.payments.push({ id: 'payment-b', transactionHash: TX_A, amountMicros: 1000 });
  const api = await chainApi(t, { task });
  const response = await fetch(api.endpoint('verify-chain'), { method: 'POST' });
  const evidence = await response.json();
  assert.equal(response.status, 200);
  assert.equal(evidence.payments.length, 2);
  assert.equal(evidence.payments[0].verified, true);
  assert.equal(evidence.payments[1].verified, false);
  assert.equal(evidence.verified, false);
  assert.equal(api.calls.length, 2);
});

test('historical payment authorization identities take precedence over current wallet settings', async t => {
  const task = liveTask();
  task.events = [
    { type: 'x402_quote_validated', details: { paymentId: 'authorization-a', payTo: OLD_PAY_TO } },
    { type: 'x402_authorization_saved', details: { paymentId: 'authorization-a', payer: OLD_PAYER } },
    { type: 'settled', details: { paymentId: 'payment-a', authorizationId: 'authorization-a' } },
  ];
  const api = await chainApi(t, { task });
  const response = await fetch(api.endpoint('verify-chain'), { method: 'POST' });
  assert.equal((await response.json()).verified, true);
  assert.deepEqual(api.calls, [{ transactionHash: TX_A, payer: OLD_PAYER, payTo: OLD_PAY_TO, amountMicros: 1000 }]);
});

test('unknown payments prevent whole-task chain verification despite valid known receipts', async t => {
  const task = liveTask();
  task.status = 'partial';
  task.requests.push({ id: 'request-b', status: 'unknown' });
  const api = await chainApi(t, { task });
  const response = await fetch(api.endpoint('verify-chain'), { method: 'POST' });
  const evidence = await response.json();
  assert.equal(evidence.payments[0].verified, true);
  assert.equal(evidence.unknownPayments, 1);
  assert.equal(evidence.verified, false);
  const saved = await (await fetch(api.endpoint('chain-evidence'))).json();
  assert.equal(saved.verified, false);
  assert.equal(saved.stale, false);
});

test('recovery endpoint awaits engine recovery, preserves busy errors and enforces mutation origin', async t => {
  const ids = [];
  let busy = false;
  const api = await chainApi(t, { recoverTask: async id => {
    ids.push(id);
    if (busy) throw Object.assign(new Error('任务正在恢复。'), { code: 'TASK_BUSY', status: 409 });
    await Promise.resolve();
    return { ...liveTask(), status: 'completed', recovered: true };
  } });
  let response = await fetch(api.endpoint('recover'), { method: 'POST', headers: { Origin: 'https://evil.example' } });
  assert.equal(response.status, 403);
  assert.equal(ids.length, 0);
  response = await fetch(api.endpoint('recover'), { method: 'POST', headers: { Origin: api.baseURL } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).recovered, true);
  assert.deepEqual(ids, [fixture.id]);
  busy = true;
  response = await fetch(api.endpoint('recover'), { method: 'POST' });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /正在恢复/);
});

test('workload, price and mandate limits are validated at the HTTP boundary', () => {
  const hours = validateTask({ workload: 'hours', assets: ['BTC'] });
  assert.equal(hours.workload, 'hours');
  assert.equal(hours.units.length, 24);
  assert.equal(hours.priceMicros, 10000);
  assert.equal(hours.dailyCapMicros, 100000000);
  assert.equal(hours.units[0], 'BTC:144');
  assert.throws(() => validateTask({ workload: 'bogus' }), /未知实验负载/);
  assert.throws(() => validateTask({ perTxCapMicros: -1 }), /单笔上限/);
  assert.throws(() => validateTask({ dailyCapMicros: 1000000001 }), /日限额/);
  assert.throws(() => validateTask({ mandateId: 'Bad Id' }), /mandate/);
  const adapters = { bailian: { configured: true }, openai: { configured: false }, x402: { configured: false } };
  assert.throws(() => validateTask({ workload: 'hours', agentMode: 'bailian' }, { adapters }), /只支持 3 资产/);
});
