import test from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount } from 'viem/accounts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../server/engine.js';
import { buildMandateTypedData, buildRevocationTypedData, hashResources, ZERO_ADDRESS, SIMULATED_ASSET, SIMULATED_NETWORK } from '../server/mandate.js';
const owner = privateKeyToAccount(`0x${'61'.repeat(32)}`);
const supervisor = privateKeyToAccount(`0x${'62'.repeat(32)}`);
const worker = privateKeyToAccount(`0x${'63'.repeat(32)}`);
let sequence = 0;
export async function signGrant(id, signer, delegate, parent, cap = 5000, overrides = {}) {
  const seconds = Math.floor(Date.now()/1000);
  const allowedResources = ['market-data/BTC','market-data/ETH','market-data/SOL'];
  const mandate = { mandateId:id, principal:signer.address, agentId:'agentpay:scripted',
    allowedResourcesHash:hashResources(allowedResources), payTo:ZERO_ADDRESS, network:SIMULATED_NETWORK,
    asset:SIMULATED_ASSET, perCallCapMicros:1000, taskCapMicros:cap, dailyCapMicros:10000,
    validAfter:parent?.validAfter ?? seconds-60, validBefore:parent?.validBefore ?? seconds+3600,
    nonce:`0x${(++sequence).toString(16).padStart(64,'0')}`, revocationEpoch:0,
    version:2, delegate:delegate.address, parentId:parent?.id ?? '', parentHash:parent?.mandateHash ?? `0x${'0'.repeat(64)}`,
    ...overrides };
  return {mandate,allowedResources,signature:await signer.signTypedData(buildMandateTypedData(mandate))};
}
async function tree(engine) {
  const envelope = await signGrant('root',owner,supervisor);
  const root = await engine.registerMandate(envelope);
  const middle = await engine.registerMandate(await signGrant('supervisor',supervisor,worker,root));
  const a = await engine.registerMandate(await signGrant('worker-a',worker,worker,middle,3000));
  const b = await engine.registerMandate(await signGrant('worker-b',worker,worker,middle,2000));
  return {root,middle,a,b,envelope};
}
const buy = (engine,id,assets=['BTC','ETH','SOL'],budget=3000) => engine.createTask({mandateId:id,assets,budgetMicros:budget,scenario:'concurrent'});

test('three-level signed delegation caps concurrent tasks and persists aggregate audit after restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'agentpay-delegation-'));
  const dbPath=join(dir,'lab.sqlite');
  let engine=createEngine({dbPath,stepDelayMs:0});
  t.after(()=>{engine.close();rmSync(dir,{recursive:true,force:true});});
  await tree(engine);
  const tasks=[buy(engine,'worker-a'),buy(engine,'worker-b',['BTC','ETH'],2000),buy(engine,'worker-b',['SOL'],1000)];
  const results=await Promise.all(tasks.map(task=>engine.waitForTask(task.id)));
  assert.equal(results.reduce((n,task)=>n+task.spentMicros,0),5000);
  assert.equal(engine.getMandate('worker-b').budget.spentMicros,2000);
  assert.equal(engine.getMandate('root').budget.reservedMicros,0);
  assert.equal(engine.getMandate('root').budget.spentMicros,5000);
  assert.equal(results[0].authorization.chain.length,3);
  await assert.rejects(engine.registerMandate(await signGrant('too-many',worker,worker,engine.getMandate('supervisor'),1000)),/额度/);
  engine.close();
  engine=createEngine({dbPath,stepDelayMs:0});
  assert.equal(engine.getMandate('root').budget.spentMicros,5000);
});

test('delegation rejects over-allocation, forged parent binding and expanded scope',async t=>{
  const engine=createEngine({stepDelayMs:0});t.after(()=>engine.close());
  const {root,middle}=await tree(engine);
  await assert.rejects(engine.registerMandate(await signGrant('extra',worker,worker,middle,1000)),/额度/);
  await assert.rejects(engine.registerMandate(await signGrant('wrong-signer',owner,worker,root,1000)),/父授权/);
  await assert.rejects(engine.registerMandate(await signGrant('wide',supervisor,worker,root,1000,{perCallCapMicros:2000,taskCapMicros:2000})),/范围/);
  const changed=await signGrant('changed',owner,supervisor,null);
  changed.mandate.delegate=worker.address;
  await assert.rejects(engine.registerMandate(changed),/签名/);
  assert.equal(engine.getMandate('root').budget.allocatedMicros,5000);
});

test('parent revocation prevents descendant admission while retaining paid audit',async t=>{
  const engine=createEngine({stepDelayMs:0});t.after(()=>engine.close());
  const {envelope}=await tree(engine);
  const task=buy(engine,'worker-a',['BTC'],1000);await engine.waitForTask(task.id);
  const revocation={mandateId:'root',principal:owner.address,nonce:envelope.mandate.nonce,revocationEpoch:1,revokedAt:Math.floor(Date.now()/1000)};
  await engine.revokeMandate('root',{revocation,signature:await owner.signTypedData(buildRevocationTypedData(revocation))});
  assert.throws(()=>buy(engine,'worker-b',['BTC'],1000),/撤销/);
  assert.equal(engine.getMandate('root').budget.spentMicros,1000);
});

test('two tasks sharing a delegated cap wait until finality safely releases the original reservation',async t=>{
  let expired=false;
  const calls=[];
  const payTo=`0x${'71'.repeat(20)}`;
  const engine=createEngine({stepDelayMs:0,autoReconcileIntervalMs:0,env:{X402_PAY_TO:payTo},
    livePurchase:async input=>{
      calls.push(input);
      if(input.asset==='BTC') throw Object.assign(new Error('unknown'),{code:'PAYMENT_OUTCOME_UNKNOWN'});
      return {amountMicros:1000,transactionHash:`0x${'ee'.repeat(32)}`,data:{symbol:'ETH',unit:'ETH',price:1,change24h:0}};
    },
    liveFinalityProbe:async()=>expired ? {outcome:'expired_unpaid',amountMicros:1000,used:false,validBefore:100,finalizedBlock:{number:'3',timestamp:100}} : {outcome:'unknown'},
  });t.after(()=>engine.close());
  const live={payTo,network:'eip155:84532',asset:'0x036CbD53842c5426634e7929541eC2318f3dCF7e'};
  const root=await engine.registerMandate(await signGrant('live-root',owner,supervisor,null,5000,live));
  const child=await engine.registerMandate(await signGrant('live-child',supervisor,worker,root,1000,live));
  const a=engine.createTask({mandateId:child.id,assets:['BTC'],budgetMicros:1000,settlementMode:'base-sepolia'});await engine.waitForTask(a.id);
  const b=engine.createTask({mandateId:child.id,assets:['ETH'],budgetMicros:1000,settlementMode:'base-sepolia'});
  await engine.waitForTask(b.id);
  assert.equal(engine.getTask(b.id).status,'waiting_budget');
  assert.equal(engine.getMandate(root.id).budget.reservedMicros,1000);
  await engine.reconcilePendingPayments();
  assert.equal(calls.some(call=>call.asset==='ETH'),false);
  expired=true;
  await engine.reconcilePendingPayments();
  await engine.reconcilePendingPayments();
  assert.equal(engine.getMandate(root.id).budget.spentMicros,1000);
  assert.equal(engine.getMandate(root.id).budget.reservedMicros,0);
  assert.equal(calls.filter(call=>call.asset==='ETH').length,1);
  assert.equal(engine.getTask(a.id).metrics.releasedReservationMicros,1000);
});

test('ancestor revocation during payment permits the admitted settlement and blocks later requests',async t=>{
  let release;
  let entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const payTo=worker.address;
  const engine=createEngine({stepDelayMs:0,env:{X402_PAY_TO:payTo},livePurchase:async input=>{
    entered();await gate;
    return {amountMicros:1000,transactionHash:`0x${'aa'.repeat(32)}`,data:{symbol:input.asset,unit:input.asset,price:1,change24h:0}};
  }});t.after(()=>{release();engine.close();});
  const live={payTo,network:'eip155:84532',asset:'0x036CbD53842c5426634e7929541eC2318f3dCF7e'};
  const envelope=await signGrant('root',owner,supervisor,null,5000,live);
  const root=await engine.registerMandate(envelope);
  const child=await engine.registerMandate(await signGrant('child',supervisor,worker,root,2000,live));
  const task=engine.createTask({mandateId:child.id,assets:['BTC','ETH'],budgetMicros:2000,settlementMode:'base-sepolia'});
  await started;
  const revocation={mandateId:root.id,principal:owner.address,nonce:envelope.mandate.nonce,revocationEpoch:1,revokedAt:Math.floor(Date.now()/1000)};
  await engine.revokeMandate(root.id,{revocation,signature:await owner.signTypedData(buildRevocationTypedData(revocation))});
  assert.equal(engine.getMandate(root.id).budget.reservedMicros,1000);
  release();const result=await engine.waitForTask(task.id);
  assert.equal(result.spentMicros,1000);
  assert.equal(result.requests.filter(request=>request.status==='blocked').length,1);
  assert.equal(engine.getMandate(root.id).budget.reservedMicros,0);
});

test('HTTP import and task export expose the verified chain and aggregate budget',async t=>{
  const {createApp}=await import('../server/index.js');
  const engine=createEngine({stepDelayMs:0});t.after(()=>engine.close());
  const app=createApp({engine});const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}`;
  const envelope=await signGrant('root',owner,supervisor,null);
  const response=await fetch(url+'/api/mandates',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(envelope)});
  assert.equal(response.status,201);
  const root=await response.json();
  await engine.registerMandate(await signGrant('child',supervisor,worker,root,1000));
  const taskResponse=await fetch(url+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mandateId:'child',assets:['BTC'],budgetMicros:1000})});
  assert.equal(taskResponse.status,201);const created=await taskResponse.json();await engine.waitForTask(created.id);
  const task=await fetch(url+'/api/tasks/'+created.id).then(response=>response.json());
  assert.equal(task.authorization.chain.length,2);
  assert.equal(task.authorization.chain[1].budget.spentMicros,1000);
});
