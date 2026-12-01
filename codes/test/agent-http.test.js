import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAgentRouter } from '../server/agent-http.js';

async function fixture(t) {
  const calls = [];
  const sessions = new Map();
  const runtime = {
    listSessions:()=>[...sessions.values()],
    createSession:async({title,budgetMicros})=>{
      const s={id:'s1',title:title || '新会话',status:'idle',messages:[],events:[],budget:{budgetMicros,spentMicros:0,reservedMicros:0,revoked:false}};
      sessions.set(s.id,s); return s;
    },
    getSession:id=>sessions.get(id),
    sendMessage:async(id,input)=>{calls.push(['message',input]);return sessions.get(id);},
    updateBudget:async(id,value)=>{sessions.get(id).budget.budgetMicros=value;},
    stopSession:async(id)=>{sessions.get(id).status='stopped';},
  };
  const payments={
    getWallets:async()=>({network:'eip155:84532',wallets:[]}),
    listServices:async()=>[],listInvoices:async()=>[],listPayments:async()=>[],
    createInvoice:async(input)=>{calls.push(['invoice',input]);return {id:'i1',...input,status:'unpaid'};},
    getInvoice:async()=>null,
    verifyPayment:async id=>({id,verified:true}),
    recoverPayment:async input=>{calls.push(['recover',input]);return {id:input.paymentId,status:'unknown'};},
  };
  const app=express(); app.use(express.json());
  app.use('/api/agent',createAgentRouter({runtime,payments,adapterStatus:()=>({bailian:{configured:true,model:'qwen-plus'},x402:{configured:true}})}));
  app.use((e,_req,res,_next)=>res.status(500).json({error:'Internal error'}));
  const server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',error=>error ? reject(error) : resolve(s));s.on('error',reject);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/api/agent`;
  const req=async(path,method='GET',body)=>fetch(`${base}${path}`,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {calls,sessions,req};
}

test('agent HTTP creates configurable-budget sessions and preserves message idempotency IDs',async t=>{
  const {req,calls}=await fixture(t);
  const created=await req('/sessions','POST',{budgetMicros:12000});
  assert.equal(created.status,201);assert.equal((await created.json()).budget.budgetMicros,12000);
  const response=await req('/sessions/s1/messages','POST',{text:'  查询余额  ',clientRequestId:'stable-request-1'});
  assert.equal(response.status,202);assert.deepEqual(calls[0],['message',{text:'查询余额',clientRequestId:'stable-request-1'}]);
});

test('agent HTTP rejects invalid money and missing message IDs before runtime admission',async t=>{
  const {req,calls}=await fixture(t);
  for (const amount of [-1,0.1,100000001,'1000']) assert.equal((await req('/sessions','POST',{budgetMicros:amount})).status,400);
  await req('/sessions','POST',{});
  assert.equal((await req('/sessions/s1/messages','POST',{text:'支付订单'})).status,400);
  assert.equal((await req('/sessions/s1/messages','POST',{text:' '.repeat(8),clientRequestId:'r1'})).status,400);
  assert.equal(calls.length,0);
});

test('agent HTTP separates creating receivables from executing payments',async t=>{
  const {req,calls}=await fixture(t);
  assert.equal((await req('/invoices','POST',{title:'报告服务',amountMicros:0})).status,400);
  const result=await req('/invoices','POST',{title:'报告服务',amountMicros:2300});
  assert.equal(result.status,201);
  assert.equal((await result.json()).status,'unpaid');
  assert.deepEqual(calls.map(c=>c[0]),['invoice']);
});

test('agent HTTP recovery requires a known session and preserves payment identity',async t=>{
  const {req,calls}=await fixture(t);
  assert.equal((await req('/payments/p1/recover','POST',{sessionId:'missing'})).status,404);
  await req('/sessions','POST',{});
  const response=await req('/payments/p1/recover','POST',{sessionId:'s1'});
  assert.equal(response.status,200);
  assert.deepEqual(calls[0],['recover',{sessionId:'s1',paymentId:'p1'}]);
});

test('agent HTTP config identifies real model and honest ledger scope; missing records return 404',async t=>{
  const {req}=await fixture(t);
  const config=await (await req('/config')).json();
  assert.equal(config.model,'qwen-plus');assert.equal(config.defaultBudgetMicros,100000);
  assert.equal(config.network,'eip155:84532');assert.match(config.ledgerScope,/不是钱包全部/);
  assert.equal((await req('/sessions/missing')).status,404);
  assert.equal((await req('/invoices/missing')).status,404);
});
