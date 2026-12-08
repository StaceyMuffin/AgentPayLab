import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { createEngine } from '../server/engine.js';
import { buildMandateTypedData, buildRevocationTypedData, hashResources, ZERO_ADDRESS, SIMULATED_ASSET, SIMULATED_NETWORK } from '../server/mandate.js';
import { merchantResponse } from './example-receipt-merchant.js';
import { checkDelivery } from '../server/delivery-receipt.js';
import { STRESS_SCENARIOS } from '../server/stress.js';

const directory=resolve(process.argv[2] || '../final-presentation/feedback-acceptance-2026-12-04');
mkdirSync(directory,{recursive:true});
const accounts=['61','62','63'].map(byte=>privateKeyToAccount(`0x${byte.repeat(32)}`));
let nonce=0;
async function grant(engine,id,signer,delegate,parent,cap,live=false) {
  const seconds=Math.floor(Date.now()/1000);
  const allowedResources=['market-data/BTC','market-data/ETH','market-data/SOL'];
  const mandate={mandateId:id,principal:signer.address,agentId:'agentpay:scripted',allowedResourcesHash:hashResources(allowedResources),
    payTo:live ? accounts[2].address : ZERO_ADDRESS,network:live?'eip155:84532':SIMULATED_NETWORK,
    asset:live?'0x036CbD53842c5426634e7929541eC2318f3dCF7e':SIMULATED_ASSET,
    perCallCapMicros:1000,taskCapMicros:cap,dailyCapMicros:10000,
    validAfter:parent?.validAfter ?? seconds-60,validBefore:parent?.validBefore ?? seconds+3600,
    nonce:`0x${(++nonce).toString(16).padStart(64,'0')}`,revocationEpoch:0,version:2,delegate:delegate.address,
    parentId:parent?.id ?? '',parentHash:parent?.mandateHash ?? `0x${'0'.repeat(64)}`};
  const envelope={mandate,allowedResources,signature:await signer.signTypedData(buildMandateTypedData(mandate))};
  const record=await engine.registerMandate(envelope);
  return {record,envelope};
}
const output={generatedAt:new Date().toISOString(),evidenceType:'local-simulation-and-signed-fixtures',delegation:[],finality:[],comparisons:[]};
for(let repeat=0;repeat<5;repeat++) {
  const engine=createEngine({stepDelayMs:repeat%3});
  try {
    const root=await grant(engine,'root',accounts[0],accounts[1],null,5000);
    const middle=await grant(engine,'supervisor',accounts[1],accounts[2],root.record,5000);
    const a=await grant(engine,'worker-a',accounts[2],accounts[2],middle.record,3000);
    const b=await grant(engine,'worker-b',accounts[2],accounts[2],middle.record,2000);
    if(repeat===0) for(const item of [root,middle,a,b]) writeFileSync(resolve(directory,item.record.id+'.json'),JSON.stringify(item.envelope,null,2));
    const specs=[{mandateId:'worker-a',assets:['BTC','ETH','SOL'],budgetMicros:3000},{mandateId:'worker-b',assets:['BTC','ETH'],budgetMicros:2000},{mandateId:'worker-b',assets:['SOL'],budgetMicros:1000}];
    if(repeat%2) specs.reverse();
    const tasks=specs.map(spec=>engine.createTask({...spec,scenario:'concurrent'}));
    await Promise.all(tasks.map(task=>engine.waitForTask(task.id)));
    const audit=engine.getMandate('root');
    assert.equal(audit.budget.spentMicros,5000);assert.equal(audit.budget.reservedMicros,0);
    const revocation={mandateId:'root',principal:accounts[0].address,nonce:root.envelope.mandate.nonce,revocationEpoch:1,revokedAt:Math.floor(Date.now()/1000)};
    const revocationEnvelope={revocation,signature:await accounts[0].signTypedData(buildRevocationTypedData(revocation))};
    await engine.revokeMandate('root',revocationEnvelope);
    assert.throws(()=>engine.createTask(specs[0]),/撤销/);
    output.delegation.push({repeat,order:specs.map(spec=>spec.mandateId),mandates:engine.listMandates(),tasks:engine.listTasks(),revocationEnvelope});
  } finally {engine.close();}
}
for(const outcome of ['expired_unpaid','settled','unknown']) {
  let final=false;
  const engine=createEngine({stepDelayMs:0,autoReconcileIntervalMs:0,env:{X402_PAY_TO:accounts[2].address},
    livePurchase:async input=>{
      if(input.asset==='BTC') throw Object.assign(new Error('fixture timeout'),{code:'PAYMENT_OUTCOME_UNKNOWN'});
      return {amountMicros:1000,transactionHash:`0x${'ee'.repeat(32)}`,data:{symbol:'ETH',unit:'ETH',price:1,change24h:0}};
    },
    liveFinalityProbe:async()=> !final || outcome==='unknown' ? {outcome:'unknown'} : outcome==='expired_unpaid'
      ? {outcome,amountMicros:1000,used:false,validBefore:100,finalizedBlock:{number:'3',timestamp:100}}
      : {outcome,amountMicros:1000,used:true,nonce:`0x${'44'.repeat(32)}`,paymentId:'fixture',transactionHash:`0x${'55'.repeat(32)}`,transfer:{verified:true}},
  });
  try {
    const root=await grant(engine,'root',accounts[0],accounts[1],null,5000,true);
    await grant(engine,'child',accounts[1],accounts[2],root.record,1000,true);
    const spec={mandateId:'child',budgetMicros:1000,settlementMode:'base-sepolia'};
    const a=engine.createTask({...spec,assets:['BTC']});await engine.waitForTask(a.id);
    const b=engine.createTask({...spec,assets:['ETH']});await engine.waitForTask(b.id);
    const before=engine.listTasks();final=true;
    await engine.reconcilePendingPayments();await engine.reconcilePendingPayments();
    const budget=engine.getMandate('root').budget;
    assert.equal(budget.reservedMicros,outcome==='unknown'?1000:0);
    assert.equal(budget.spentMicros,outcome==='unknown'?0:1000);
    output.finality.push({outcome,evidenceType:'injected-chain-state',before,after:engine.listTasks(),budget});
  } finally {engine.close();}
}
const scenarios=['normal','lost_response','timeout_after_payment','duplicate','concurrent','revoke_pending',...STRESS_SCENARIOS.map(item=>item.id)];
for(let repeat=0;repeat<3;repeat++) {
  const engine=createEngine({stepDelayMs:repeat%3});
  try {
    for(const scenario of scenarios) output.comparisons.push({repeat,result:await engine.runComparison({scenario,budgetMicros:scenario==='concurrent'?2000:5000})});
  } finally {engine.close();}
}
const request={signer:accounts[2].address,unit:'BTC',snapshotId:'example',binding:{paymentId:'example-payment',transaction:`0x${'11'.repeat(32)}`,
  resourceUrl:'http://localhost:4022/market-data/BTC',network:'eip155:84532',payer:accounts[0].address,payTo:accounts[2].address,
  asset:'0x036CbD53842c5426634e7929541eC2318f3dCF7e',amountMicros:1000}};
const data={unit:'BTC',symbol:'BTC',source:'synthetic',snapshotId:'example',asOf:'2026-12-04T00:00:00Z',price:1,change24h:0,volume24h:1};
const response=await merchantResponse(request,data,accounts[2]);
assert.equal((await checkDelivery({...response,...request})).verified,true);
for(const [name,value] of Object.entries({'trusted-request':request,'merchant-response':response,'example-data':data})) writeFileSync(resolve(directory,name+'.json'),JSON.stringify(value,null,2));
writeFileSync(resolve(directory,'results.json'),JSON.stringify(output,null,2));
console.log(JSON.stringify({directory,delegationRuns:output.delegation.length,finalityCases:output.finality.length,comparisons:output.comparisons.length,tasks:output.comparisons.length*3}));
