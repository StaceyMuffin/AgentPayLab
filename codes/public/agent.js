import { serverText, agentEventText } from './display-text.js';

const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = value => value === null || value === undefined ? 'Unavailable' : (Number(value) / 1e6).toFixed(6).replace(/\.?0+$/, '') || '0';
const labels = {running:'Running',idle:'Ready for your next message',error:'Error',stopped:'Turn stopped',interrupted:'Interrupted',pending:'Pending',unknown:'Unknown outcome',settled:'Settlement recorded',failed:'Failed',unpaid:'Awaiting payment',paid:'Paid'};
const state = {config:null,session:null,busy:false,poll:null,version:0,pending:null,initialized:false,walletBusy:false};
const visible = () => !location.hash || location.hash === '#agent';
async function api(path, method='GET', body) {
  const res = await fetch(`/api/agent${path}`, {method,headers:{'Content-Type':'application/json'},...(body === undefined ? {} : {body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'The action did not finish.');
  return data;
}
function error(message='') { $('#agent-error').textContent=serverText(message); $('#agent-error').hidden=!message; }
function amount() {
  const value=$('#agent-budget').value.trim();
  if (!/^\d{1,3}(?:\.\d{1,6})?$/.test(value)) throw new Error('Enter a budget from 0 to 100 USDC, with up to 6 decimal places.');
  const [whole,fraction='']=value.split('.'); const micros=Number(whole)*1e6+Number(fraction.padEnd(6,'0'));
  if(micros>100000000) throw new Error('Session budget cannot exceed 100 test USDC.');
  return micros;
}
function render() {
  const session=state.session;
  const running=session?.status==='running';
  $('#agent-send').disabled=state.busy || running || !state.config?.configured;
  $('#agent-stop').disabled=!running || state.busy;
  $('#agent-new').disabled=state.busy;
  $('#agent-session-select').disabled=state.busy;
  $('#agent-status').textContent=labels[session?.status] || 'New chat';
  $('#agent-connection').textContent=state.config ? `${state.config.model} · ${state.config.configured?'Configured':'Not configured'} / Test wallets: ${state.config.paymentConfigured?'Configured':'Not configured'}. Use tool results to confirm the connection.` : 'Connecting…';
  const box=$('#agent-messages');
  const nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<60;
  if(session?.messages?.length) box.innerHTML=session.messages.map(message=>`<article class="agent-message ${message.role==='user'?'from-user':'from-agent'}"><h3>${message.role==='user'?'You':'Qwen'}</h3><div>${escape(message.content)}</div></article>`).join('')+(running?'<p class="agent-working">Running the model or tools. Records update as the task runs.</p>':'');
  else box.innerHTML='<div class="agent-welcome"><h2>Start by checking your wallets</h2><p>Qwen uses tools to carry out your request. Creating an invoice does not pay it. Ask explicitly to pay within the session budget.</p></div>';
  if(nearBottom) box.scrollTop=box.scrollHeight;
  const budget=session?.budget || {budgetMicros:Math.round(Number($('#agent-budget').value||0)*1e6),spentMicros:0,reservedMicros:0};
  $('#agent-budget-values').innerHTML=[['Spent',budget.spentMicros],['Reserved',budget.reservedMicros],['Available',budget.budgetMicros-budget.spentMicros-budget.reservedMicros]].map(([label,n])=>`<div><dt>${label}</dt><dd>${money(n)}</dd></div>`).join('');
  $('#agent-events').innerHTML=session?.events?.length ? session.events.slice(-100).reverse().map(event=>`<details class="agent-event"><summary><time>${escape(new Date(event.createdAt).toLocaleTimeString('en-GB'))}</time> ${escape(agentEventText(event))}</summary><pre>${escape(JSON.stringify(event.details || {},null,2))}</pre></details>`).join('') : 'Tool calls and results will appear here after a task starts.';
}
async function sessions() {
  const list=await api('/sessions');
  $('#agent-session-select').innerHTML='<option value="">New chat</option>'+list.map(s=>`<option value="${escape(s.id)}">${escape(s.title)}</option>`).join('');
  $('#agent-session-select').value=state.session?.id || '';
  return list;
}
function schedule() {
  clearTimeout(state.poll);
  if (!visible() || !state.session || (state.session.status!=='running' && !state.session.budget.reservedMicros)) return;
  const id=state.session.id, version=state.version;
  state.poll=setTimeout(async()=>{
    try {
      const next=await api(`/sessions/${encodeURIComponent(id)}`);
      if(version!==state.version) return;
      state.session=next; render();
      if(next.status!=='running') {await sessions(); await ledger(); if(next.error) error(next.error);}
    } catch(e){error(e.message);}
    if(version===state.version) schedule();
  },state.session.status==='running'?1500:5000);
}
async function select(id) {
  const version=++state.version; clearTimeout(state.poll); state.pending=null; error();
  const next=id ? await api(`/sessions/${encodeURIComponent(id)}`) : null;
  if(version!==state.version) return;
  state.session=next; $('#agent-budget').value=next ? money(next.budget.budgetMicros) : '0.1';
  try { state.pending=next ? JSON.parse(sessionStorage.getItem(`agent-pending:${next.id}`) || 'null') : null; } catch {state.pending=null;}
  if(state.pending) {$('#agent-message').value=state.pending.text;error('The last submission is not confirmed in this browser. Sending the same message reuses its original request ID.');}
  $('#agent-session-select').value=next?.id || ''; render();schedule();
}
async function ensureSession() {
  if(!state.session) {state.session=await api('/sessions','POST',{budgetMicros:amount()});++state.version; await sessions();}
}
async function send(event) {
  event.preventDefault();
  if(state.busy || state.session?.status==='running') return;
  const text=$('#agent-message').value.trim(); if(!text) return;
  state.busy=true;error();render();
  try {
    await ensureSession();
    if(state.pending && state.pending.text!==text) throw new Error('The last submission is unknown. Refresh the chat and confirm its result before sending a new task.');
    state.pending ||= {text,clientRequestId:crypto.randomUUID()};
    sessionStorage.setItem(`agent-pending:${state.session.id}`,JSON.stringify(state.pending));
    state.session=await api(`/sessions/${state.session.id}/messages`,'POST',state.pending);
    sessionStorage.removeItem(`agent-pending:${state.session.id}`);
    state.pending=null;$('#agent-message').value='';schedule();
  } catch(e){error(`${e.message} If the outcome is unknown, check the chat first. Resending the same message reuses its request ID.`);}
  finally{state.busy=false;render();}
}
async function wallets() {
  if(state.walletBusy) return;
  state.walletBusy=true;$('#agent-refresh-wallets').disabled=true;
  try {
    const data=await api('/wallets');
    $('#agent-wallets').innerHTML=data.wallets.map(w=>`<div class="agent-wallet"><h3>${escape(serverText(w.label))}</h3><code>${escape(w.address)}</code><p><strong>${money(w.balanceMicros)}</strong> test USDC</p><p>${escape(w.ethBalance ?? 'Unavailable')} test ETH</p></div>`).join('')+data.errors.map(e=>`<p class="form-error">${escape(serverText(e))}</p>`).join('')+(data.wallets.find(w=>w.id==='payer')?.ethBalance==='0'?'<p class="field-hint">The payer has no test ETH for direct transfers. The facilitator submits x402 settlement.</p>':'');
  } catch(e){$('#agent-wallets').textContent=e.message;}
  finally{state.walletBusy=false;$('#agent-refresh-wallets').disabled=false;}
}
async function ledger() {
  const results=await Promise.allSettled([api('/payments'),api('/invoices')]);
  const [payments,invoices]=results;
  $('#agent-payments').innerHTML=payments.status==='fulfilled' ? payments.value.slice(0,30).map(p=>`<article class="agent-ledger-row"><div><strong>${escape(p.title)}</strong><span>${money(p.amountMicros)} USDC · ${escape(labels[p.status]||p.status)}</span></div><code>${escape(p.id)}</code><p>${p.kind==='x402' ? `Delivery: ${p.deliveryConfirmed?'Confirmed':p.dispute?'Disputed':'Unconfirmed'} · `:'Direct transfer · '}${p.verified?'Verified on-chain':'Not verified on-chain'}</p>${p.transactionHash?`<p><a href="https://sepolia.basescan.org/tx/${escape(p.transactionHash)}" target="_blank" rel="noopener noreferrer">View transaction</a></p><button class="button secondary small" data-verify-payment="${escape(p.id)}">Verify independently</button>`:''}${p.error?`<p class="form-error">${escape(serverText(p.error))}</p>`:''}</article>`).join('') || '<p class="field-hint">No payments yet. Checking or creating invoices does not make a payment.</p>' : `<p class="form-error">${escape(serverText(payments.reason.message))}</p>`;
  $('#agent-invoices').innerHTML=invoices.status==='fulfilled' ? invoices.value.slice(0,30).map(i=>`<article class="agent-ledger-row"><div><strong>${escape(i.title)}</strong><span>${money(i.amountMicros)} USDC · ${escape(labels[i.status]||i.status)}</span></div><code>${escape(i.id)}</code><p>Receiver address ${escape(i.payTo)}</p></article>`).join('') || '<p class="field-hint">No invoices yet. After creating one, ask the agent to pay its invoice ID.</p>' : `<p class="form-error">${escape(serverText(invoices.reason.message))}</p>`;
}
async function enter() {
  if(!visible()) {clearTimeout(state.poll);return;}
  try {
    state.config=await api('/config');render();
    const list=await sessions();
    if(!state.initialized) {state.initialized=true;await select(list[0]?.id || '');}
    else if(state.session) await select(state.session.id);
    await Promise.all([wallets(),ledger()]);
  }catch(e){error(e.message);}
}
$('#agent-message-form').addEventListener('submit',send);
$('#agent-new').addEventListener('click',()=>select('').then(()=>$('#agent-message').focus()).catch(e=>error(e.message)));
$('#agent-session-select').addEventListener('change',e=>select(e.target.value).catch(e=>error(e.message)));
$('#agent-budget-form').addEventListener('submit',async e=>{
  e.preventDefault();if(state.busy)return;state.busy=true;render();error();
  try {const budgetMicros=amount();await ensureSession();state.session=await api(`/sessions/${state.session.id}/budget`,'PATCH',{budgetMicros});}
  catch(e){error(e.message);}finally{state.busy=false;render();}
});
$('#agent-stop').addEventListener('click',async()=>{
  if(!state.session)return;state.busy=true;render();
  try{state.session=await api(`/sessions/${state.session.id}/stop`,'POST',{});clearTimeout(state.poll);}
  catch(e){error(e.message);}finally{state.busy=false;render();}
});
$('#agent-refresh-wallets').addEventListener('click',wallets);
$('#agent-refresh-ledger').addEventListener('click',async e=>{e.target.disabled=true;try{await ledger();}finally{e.target.disabled=false;}});
$('#agent-payments').addEventListener('click',async e=>{
  const button=e.target.closest('[data-verify-payment]');if(!button)return;button.disabled=true;
  try{await api(`/payments/${button.dataset.verifyPayment}/verify`,'POST',{});await ledger();}catch(e){error(e.message);}finally{button.disabled=false;}
});
document.querySelectorAll('[data-agent-prompt]').forEach(b=>b.addEventListener('click',()=>{$('#agent-message').value=b.dataset.agentPrompt;$('#agent-message').focus();}));
window.addEventListener('hashchange',enter);
window.addEventListener('beforeunload',()=>clearTimeout(state.poll));
enter();
