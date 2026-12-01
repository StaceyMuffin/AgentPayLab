// Explicit integration acceptance. Default is read-only plus an unpaid invoice.
// --pay additionally authorizes ONE 0.001 test-USDC invoice in a 0.001 session.
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
const base = 'http://127.0.0.1:4330/api/agent';
const pay = process.argv.includes('--pay');
const directory = resolve('reports/qwen-wallet-integration-2026-12-01');
mkdirSync(directory,{recursive:true});
const checkpoint=resolve(directory,'acceptance.json');
let report=existsSync(checkpoint)?JSON.parse(readFileSync(checkpoint,'utf8')):{startedAt:new Date().toISOString(),mode:'Qwen + Base Sepolia',budgetMicros:1000};
const save=()=>writeFileSync(checkpoint,JSON.stringify(report,null,2)+'\n');
const api=async(path,method='GET',body)=>{
  const response=await fetch(`${base}${path}`,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25000)});
  const value=await response.json();if(!response.ok)throw new Error(`HTTP ${response.status}: ${value.error}`);return value;
};
async function turn(text,id) {
  await api(`/sessions/${report.sessionId}/messages`,'POST',{text,clientRequestId:id});
  const deadline=Date.now()+150000;
  while(Date.now()<deadline) {
    const session=await api(`/sessions/${report.sessionId}`);
    if(session.status!=='running')return session;
    await new Promise(r=>setTimeout(r,1500));
  }
  throw new Error('Acceptance wait timed out; inspect the same session. Never create a second payment.');
}
try {
  report.config=await api('/config');
  report.walletsBefore ||= await api('/wallets');
  if(!report.sessionId) {report.sessionId=(await api('/sessions','POST',{title:'Qwen 与测试钱包接入验收',budgetMicros:1000})).id;save();}
  if(!report.invoiceId) {
    const session=await turn('查询付款和收款钱包的余额、当前会话预算，然后创建且只创建一张金额为 0.001 USDC、标题为“接入验收”的测试收款单。不要付款。','acceptance-create-v1');
    const created=session.events.find(e=>e.type==='tool_result'&&e.details?.tool==='create_invoice'&&e.details.result?.ok);
    if(!created)throw new Error('Qwen did not create the expected invoice.');
    report.invoiceId=created.details.result.data.id;report.readOnlySession=session;save();
    console.log(JSON.stringify({stage:'qwen_tools',sessionId:report.sessionId,invoiceId:report.invoiceId,toolCalls:session.events.filter(e=>e.type==='tool_call').map(e=>e.details.tool)}));
  }
  if(pay) {
    const session=await turn(`请使用 pay_invoice 支付收款单 ${report.invoiceId}，只支付这一张 0.001 测试 USDC 账单。然后核验这笔交易并查询这张收款单。若付款结果未知，只查询状态，不创建新付款，不转账。`,'acceptance-pay-v2');
    report.paymentSession=session;save();
  }
  report.payments=await api(`/payments?sessionId=${report.sessionId}`);
  report.invoice=await api(`/invoices/${report.invoiceId}`);
  report.walletsAfter=await api('/wallets');report.checkedAt=new Date().toISOString();
  report.passed=pay && report.payments.length===1 && report.payments[0].status==='settled' && report.payments[0].verified && report.payments[0].deliveryConfirmed && report.invoice.status==='paid';
  save();console.log(JSON.stringify({passed:report.passed,payRequested:pay,invoiceStatus:report.invoice.status,payments:report.payments.map(p=>({id:p.id,status:p.status,amountMicros:p.amountMicros,transactionHash:p.transactionHash,verified:p.verified,deliveryConfirmed:p.deliveryConfirmed,error:p.error})),report:checkpoint},null,2));
} catch(error){report.error=error.message;save();console.error(error.message);process.exitCode=1;}
