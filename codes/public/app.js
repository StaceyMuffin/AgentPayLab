import { serverText, stressScenarios } from './display-text.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const state = { config: null, mandates: [], task: null, tasks: [], comparisons: [], comparison: null, tab: 'events', view: 'workspace', polling: null, busy: false, comparing: false, mutation: false, mutationAction: null, verifying: false, verifyingTaskId: null, preflight: null, preflightBusy: false, chainEvidence: new Map(), evidenceErrors: new Map(), evidenceVersions: new Map(), loadVersion: 0 };
let comparisonOverflowObserver;
const scenarios = {
  normal: { label: 'Normal run', short: 'Normal run', description: 'Complete payment and data delivery normally.' },
  lost_response: { label: 'Retry after a lost response', short: 'Lost response', description: 'Lose the reply after settlement and check for duplicate payments.' },
  timeout_after_payment: { label: 'Timeout after payment', short: 'Timeout after payment', description: 'Time out after payment and check safe recovery.' },
  duplicate: { label: 'Repeat the same request', short: 'Repeated request', description: 'Repeat the request and check for duplicate payments.' },
  concurrent: { label: 'Concurrent budget requests', short: 'Concurrent requests', description: 'Send requests at the same time and check for overspending.' },
  revoke_pending: { label: 'Revoke while payment is pending', short: 'Revoked in flight', description: 'Stop new requests; already admitted payments may still finish.' },
};
Object.assign(scenarios, stressScenarios);
const strategies = { controlled: 'Full controller', idempotent: 'Idempotency only', baseline: 'Pay-per-call baseline' };
const workloads = {
  assets: { label: '3 asset snapshots', priceMicros: 1000, defaultBudget: '0.005', units: 3 },
  hours: { label: '24 hourly candles', priceMicros: 10000, defaultBudget: '0.240000', units: 24 },
};
const currentWorkload = () => $('#workload')?.value === 'hours' ? 'hours' : 'assets';
const statuses = { queued: 'Queued', running: 'Running', completed: 'Completed', partial: 'Partly completed', revoked: 'New requests stopped', failed: 'Failed', interrupted: 'Interrupted', ready: 'Ready to start', blocked: 'Blocked', reserved: 'Reserved', pending: 'Awaiting settlement', settled: 'Settled', delivered: 'Delivered', succeeded: 'Completed', fulfilled: 'Completed', retrying: 'Retrying', unknown: 'Unknown outcome', payment_unknown: 'Payment unknown', settlement_pending: 'Settlement unknown', denied: 'Not admitted', cached: 'Result reused', paid: 'Paid', failed_unsubmitted: 'Payment not submitted' };
const eventTypes = { task_created: 'Task created', task_started: 'Task started', task_completed: 'Task completed', task_finished: 'Task finished', task_failed: 'Failed', agent_started: 'Agent running', agent_tool_call: 'Tool call', agent_response: 'Agent reply', request_created: 'Data request', request_started: 'Request started', payment_reserved: 'Reserved budget', budget_reserved: 'Reserved budget', payment_settled: 'Payment settled', merchant_settled: 'Merchant paid', response_lost: 'Fault injected', response_timeout: 'Response timeout', retry: 'Retry', request_retry: 'Retry', request_blocked: 'Request blocked', budget_blocked: 'Insufficient budget', task_revoked: 'Stop new requests', revoked: 'Stop new requests', reconciled: 'Ledger checked', reconcile: 'Ledger checked', idempotent_hit: 'Idempotency hit', cache_hit: 'Result reused', data_delivered: 'Data delivery', request_completed: 'Request completed', fault_injected: 'Fault injected' };
Object.assign(eventTypes, { created: 'Task created', started: 'Task started', finished: 'Task finished', failed: 'Failed', interrupted: 'Interrupted', admitted: 'Payment admitted', delivered: 'Data delivery', settled: 'Settlement confirmed', blocked_revoked: 'Blocked by revocation', blocked_budget: 'Blocked by budget', payment_required_simulated: 'Simulated payment required', payment_required: 'x402 payment required', payment_timeout: 'Timeout after payment', payment_unknown: 'Payment unknown', payment_failed: 'Payment failed', deduplicated: 'Request deduplicated', tool_call: 'Tool call', parallel: 'Parallel calls', duplicate_injected: 'Duplicate request injected' });
Object.assign(eventTypes, { x402_challenge: 'HTTP 402 received', x402_quote_validated: 'Quote checked', x402_authorization_saved: 'Authorization saved', x402_authorization_reused: 'Original signature reused', x402_submitted: 'Authorization submitted', x402_settlement_received: 'Settlement receipt received', x402_response_discarded: 'HTTP response fault', x402_cached_result: 'Paid result fetched', recovery_started: 'Recover original request', recovery_success: 'Recovery succeeded', recovery_failed: 'Recovery still unknown', recovery_finished: 'Recovery finished' });
Object.assign(eventTypes, { blocked_per_tx_cap: 'Blocked by per-call cap', blocked_daily_cap: 'Blocked by daily cap', authorization_state_checked: 'On-chain authorization state', authorization_probe_failed: 'Authorization check failed', manual_recovery: 'Manual recovery' });
Object.assign(eventTypes, { authorization_unused: 'Authorization not used; reservation kept', onchain_settlement_discovered: 'On-chain settlement found', chain_reconciliation: 'Chain records checked' });
Object.assign(eventTypes, { mandate_revoked: 'Signed authorization revoked', blocked_mandate: 'Blocked by signed authorization' });
Object.assign(statuses, { waiting_budget: 'Waiting for budget', expired_unpaid: 'Expired and unpaid', disputed: 'Delivery disputed', unpaid: 'Unpaid', created: 'Awaiting admission', admitted: 'Admitted', paying: 'Paying' });
Object.assign(eventTypes, { waiting_budget: 'Waiting for budget', reservation_closed: 'Reservation closed', authorization_expired_unpaid: 'Authorization expired and unused', late_settlement_confirmed: 'Late settlement confirmed', finality_probe_failed: 'Finality check pending', delivery_dispute_opened: 'Delivery dispute' });
const running = (task) => task && ['queued', 'running'].includes(task.status);
const tracking = (task) => running(task) || task?.status === 'waiting_budget'
  || (task?.settlementMode === 'base-sepolia' && task.reservedMicros > 0 && task.metrics?.unknownPayments > 0);
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const money = (micros) => (number(micros) / 1e6).toFixed(6).replace(/0{1,3}$/, '').replace(/\.$/, '.000');
const shortId = (id) => String(id || '').slice(0, 8);
const requestLabel = (id) => {
  const parts = String(id || '').split(':');
  return parts.length > 1 ? parts.slice(1).join(' · ') : String(id || '').slice(-12);
};
const time = (value, full = false) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', full ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
};
function parseMicros(value) {
  const clean = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) throw new Error('Enter a non-negative USDC amount with up to 6 decimal places.');
  const [whole, decimal = ''] = clean.split('.');
  const amount = Number(whole) * 1e6 + Number(decimal.padEnd(6, '0'));
  if (!Number.isSafeInteger(amount) || amount > 1000000) throw new Error('Task budget must be between 0 and 1 USDC.');
  return amount;
}
function parseDailyMicros(value) {
  const clean = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) throw new Error('Enter a non-negative USDC amount with up to 6 decimal places.');
  const [whole, decimal = ''] = clean.split('.');
  const amount = Number(whole) * 1e6 + Number(decimal.padEnd(6, '0'));
  if (!Number.isSafeInteger(amount) || amount > 1000000000) throw new Error('Daily cap must be between 0 and 1000 USDC.');
  return amount;
}
async function api(path, options = {}) {
  const { timeout = 30000, ...request } = options;
  const response = await fetch(path, { ...request, headers: { 'Content-Type': 'application/json', ...request.headers }, signal: AbortSignal.timeout(timeout) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Server error (${response.status}). Please try again.`);
  return payload;
}
function errorText(error) {
  if (error?.name === 'TimeoutError') return 'The server response timed out. Refresh the task to check its state; do not pay again.';
  if (error instanceof TypeError && /fetch|network|load/i.test(error.message)) return 'Cannot reach the local server. Start the app and refresh this page.';
  return serverText(error?.message) || 'The action did not finish. Please try again.';
}
function showError(selector, error) {
  const node = $(selector);
  node.textContent = errorText(error);
  node.hidden = false;
}
let toastTimer;
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 4500);
}
function updateView() {
  const requested = location.hash.slice(1) || 'agent';
  state.view = ['agent', 'workspace', 'compare', 'connections'].includes(requested) ? requested : 'workspace';
  $$('.view').forEach((node) => { node.hidden = node.id !== `view-${state.view}`; });
  $$('.nav-item').forEach((node) => { const active = node.dataset.view === state.view; node.classList.toggle('active', active); active ? node.setAttribute('aria-current', 'page') : node.removeAttribute('aria-current'); });
  $('#breadcrumb').textContent = `Project / ${{ agent: 'Agent chat', workspace: 'Task workspace', compare: 'Strategy comparison', connections: 'Connections' }[state.view]}`;
  if (state.view === 'agent') $('#environment-label').textContent = 'Qwen · Base Sepolia test assets';
  else {
    const live = state.task ? state.task.settlementMode === 'base-sepolia' : $('#settlement-mode').value === 'base-sepolia';
    const workload = state.task?.workload || currentWorkload();
    $('#environment-label').textContent = `${live ? 'Base Sepolia' : 'Simulated payments'} · ${workload === 'hours' ? 'Frozen Binance snapshot' : 'Synthetic snapshot'}`;
  }
  document.title = `${{ agent: 'Agent chat', workspace: 'Task workspace', compare: 'Strategy comparison', connections: 'Connections' }[state.view]} · AgentPay Lab`;
}
function updateFormHints() {
  const workload = currentWorkload();
  const hours = workload === 'hours';
  const count = hours ? 24 : $$('input[name="assets"]:checked').length;
  const price = state.config?.[hours ? 'hourPriceMicros' : 'priceMicros'] || workloads[workload].priceMicros;
  $('#budget-hint').textContent = hours
    ? `24 candles cost ${money(24 * price)} USDC`
    : `${count} items cost ${money(count * price)} USDC`;
  const live = $('#settlement-mode').value === 'base-sepolia';
  const model = $('#agent-mode').value === 'bailian';
  for (const option of $$('#scenario option[data-simulated-only]')) option.disabled = live;
  if ($('#scenario').selectedOptions[0]?.disabled) $('#scenario').value = 'normal';
  const scenario = $('#scenario').value;
  const faultHint = scenario === 'lost_response' ? 'Drop the x402 HTTP settlement reply, then recover using the original signature.' : scenario === 'timeout_after_payment' ? 'Inject a timeout at the HTTP settlement response boundary, then recover the original request. This does not measure chain delay.' : scenarios[scenario]?.description || '';
  const hoursHint = hours && scenario === 'concurrent' ? 'Request 24 candles in parallel. Try a 0.12 USDC budget to admit only 12.' : hours ? '24 BTC-USD hourly candles from a frozen Binance snapshot; faults affect every fifth candle.' : '';
  $('#scenario-description').textContent = model ? 'Qwen uses controlled data tools. Model runs support the normal scenario; fault tests use scripted agents.' : live ? `${faultHint} Testnet tasks use the full controller.` : (hoursHint || scenarios[scenario]?.description || '');
  $('#scenario').disabled = model;
  $('#strategy').disabled = live;
  $('#agent-mode').disabled = hours;
  if (hours) $('#agent-mode').value = 'scripted';
  $$('input[name="assets"]').forEach((node) => { node.disabled = hours; });
  $('#settlement-hint').innerHTML = live ? 'Base Sepolia test USDC.' : 'Local simulation. No on-chain payment.';
  $('#mode-summary').textContent = `${hours ? 'Hourly candles' : model ? 'Qwen' : 'Scripted'} · ${live ? 'Testnet' : 'Simulated'}`;
  renderExperimentPreview();
}

function previewBudgetMicros() {
  try { return parseMicros($('#budget')?.value || '0'); }
  catch { return 0; }
}

function renderExperimentPreview() {
  const node = $('#experiment-preview');
  if (!node) return;
  const workload = currentWorkload();
  const live = $('#settlement-mode')?.value === 'base-sepolia';
  const model = $('#agent-mode')?.value === 'bailian';
  const scenario = $('#scenario')?.value || 'normal';
  const strategy = $('#strategy')?.value || 'controlled';
  const budget = previewBudgetMicros();
  node.innerHTML = [
    `<span class="preview-chip">${esc(workloads[workload]?.label || workload)}</span>`,
    `<span class="preview-chip ${scenario === 'normal' ? '' : 'warning'}">${esc(scenarios[scenario]?.short || scenario)}</span>`,
    `<span class="preview-chip">${esc(strategies[strategy] || strategy)}</span>`,
    `<span class="preview-budget">${money(budget)} USDC</span>`,
  ].join('');
  const source = workload === 'hours' ? 'Frozen Binance snapshot' : 'Synthetic snapshot';
  if (state.view !== 'agent') $('#environment-label').textContent = `${live ? 'Base Sepolia' : 'Simulated payments'} · ${source}`;
}

function renderPipeline(task) {
  const steps = Object.fromEntries($$('.pipeline-step').map((node) => [node.dataset.stage, node]));
  Object.values(steps).forEach((node) => node.classList.remove('is-active', 'is-complete', 'is-warning'));
  if (!task) return;
  const requests = task.requests || [];
  const payments = task.payments || [];
  const metrics = task.metrics || {};
  const events = task.events || [];
  const eventNames = events.map((event) => String(event.type || ''));
  const active = running(task);
  const unknown = requests.some((request) => ['unknown', 'payment_unknown', 'settlement_pending'].includes(request.status));
  const admitted = requests.some((request) => request.admittedSequence || request.reservedMicros > 0 || ['reserved', 'pending', 'settled', 'completed', 'unknown'].includes(request.status));
  const delivered = number(metrics.completedUnits ?? metrics.completedAssets ?? requests.filter((request) => request.status === 'completed' && request.data).length);
  const total = number(metrics.totalUnits ?? metrics.totalAssets ?? task.units?.length ?? task.assets?.length);
  const reconciled = eventNames.some((name) => /reconcil|authorization_state_checked|onchain_settlement_discovered/.test(name));
  if (requests.length) steps.admission?.classList.add('is-complete');
  else if (active) steps.admission?.classList.add('is-active');
  if (admitted) steps.reserve?.classList.add('is-complete');
  else if (active && requests.length) steps.reserve?.classList.add('is-active');
  if (unknown) steps.settle?.classList.add('is-warning');
  else if (payments.length) steps.settle?.classList.add('is-complete');
  else if (active && admitted) steps.settle?.classList.add('is-active');
  if (unknown && !delivered) steps.deliver?.classList.add('is-warning');
  else if (delivered && (!total || delivered >= total || !active)) steps.deliver?.classList.add('is-complete');
  else if (active && (payments.length || delivered)) steps.deliver?.classList.add('is-active');
  if (reconciled) steps.reconcile?.classList.add('is-complete');
  else if (unknown) steps.reconcile?.classList.add('is-warning');
}
function handleWorkload() {
  $('#budget').value = workloads[currentWorkload()].defaultBudget;
  if (currentWorkload() === 'hours') $('#scenario').value = 'normal';
  updateFormHints();
  updateButtons();
}
function handleModes() {
  const live = $('#settlement-mode').value === 'base-sepolia';
  const model = $('#agent-mode').value === 'bailian';
  if (model) $('#scenario').value = 'normal';
  if (live) $('#strategy').value = 'controlled';
  updateFormHints();
  renderMandates();
}
function mandateCompatible(mandate) {
  const live = $('#settlement-mode').value === 'base-sepolia';
  const agentId = `agentpay:${$('#agent-mode').value}`;
  if (!mandate?.verified || mandate.effectiveRevoked || mandate.revokedAt || mandate.agentId !== agentId) return false;
  if (live) return mandate.network === 'eip155:84532'
    && mandate.asset?.toLowerCase() === state.config?.wallet?.token?.toLowerCase()
    && mandate.payTo?.toLowerCase() === state.config?.wallet?.payTo?.toLowerCase();
  return mandate.network === 'agentpay:simulated' && mandate.asset === 'simulated:USDC'
    && mandate.payTo?.toLowerCase() === '0x0000000000000000000000000000000000000000';
}
function renderMandates() {
  const select = $('#mandate-id');
  if (!select) return;
  const previous = select.value;
  const live = $('#settlement-mode').value === 'base-sepolia';
  const compatible = state.mandates.filter(mandateCompatible);
  const options = [`<option value="local-default" ${live ? 'disabled' : ''}>Local authorization (unsigned)</option>`];
  for (const mandate of state.mandates) {
    const valid = mandateCompatible(mandate);
    options.push(`<option value="${esc(mandate.id)}" ${valid ? '' : 'disabled'}>${esc(mandate.id)} · ${valid ? 'Signature verified' : mandate.revokedAt ? 'Revoked' : 'Does not match this mode'}</option>`);
  }
  if (live && !compatible.length) options.unshift('<option value="" selected>Import a matching signed authorization</option>');
  select.innerHTML = options.join('');
  if ([...select.options].some(option => option.value === previous && !option.disabled)) select.value = previous;
  else if (compatible.length) select.value = compatible[0].id;
  else if (!live) select.value = 'local-default';
  const selected = state.mandates.find(mandate => mandate.id === select.value);
  $('#mandate-hint').textContent = selected
    ? `Verified · Per call ${money(selected.perCallCapMicros)} / Task ${money(selected.taskCapMicros)} USDC`
    : live ? 'Import a signed authorization matching the network, receiver and agent before using the testnet.' : 'The local authorization is for simulated tests. Import a signed authorization to inspect its chain.';
}
async function importMandate(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const envelope = JSON.parse(await file.text());
    const revocationId = envelope.revocation?.mandateId;
    const mandate = revocationId
      ? await api(`/api/mandates/${encodeURIComponent(revocationId)}/revoke`, { method: 'POST', body: JSON.stringify(envelope) })
      : await api('/api/mandates', { method: 'POST', body: JSON.stringify(envelope) });
    state.mandates = await api('/api/mandates');
    renderMandates();
    if (mandateCompatible(mandate)) $('#mandate-id').value = mandate.id;
    renderMandates();
    toast(revocationId ? 'Signed revocation verified. New requests will be blocked.' : 'EIP-712 authorization verified and imported.');
  } catch (error) { showError('#form-error', error); }
  finally { event.target.value = ''; updateButtons(); }
}
function renderConfig() {
  const { bailian = {}, x402 = {} } = state.config?.adapters || {};
  const bailianOption = $('#agent-mode option[value="bailian"]');
  bailianOption.disabled = !bailian.configured;
  bailianOption.textContent = bailian.configured ? `DashScope · ${bailian.model || 'Qwen'}` : 'Qwen / DashScope (not configured)';
  const chainOption = $('#settlement-mode option[value="base-sepolia"]');
  chainOption.disabled = !x402.configured;
  chainOption.textContent = x402.configured ? 'Base Sepolia Testnet' : 'Base Sepolia (wallet not configured)';
  if (!bailian.configured) $('#agent-mode').value = 'scripted';
  if (!x402.configured) $('#settlement-mode').value = 'simulated';
  $('#connection-status').innerHTML = `<div class="connection-row"><h3>Local test engine</h3><p>Scripted tasks, fixed synthetic data, a SQLite ledger and repeatable fault injection.<small>Simulated payments do not call on-chain contracts or send transactions.</small></p><span class="status-chip">Ready</span></div>
    <div class="connection-row"><h3>DashScope / Qwen</h3><p>${esc(bailian.configured ? `Model settings loaded:${bailian.model || 'Qwen'}. Tasks use tool calls to access controlled data APIs.` : serverText(bailian.reason) || 'DASHSCOPE_API_KEY is not configured. Configure it to let Qwen call the controlled data tools.')}<small>${bailian.verified ? 'Connection verified.' : 'Settings are present; a model call has not necessarily been verified.'}</small></p><span class="status-chip ${bailian.configured ? '' : 'status-ready'}">${bailian.configured ? 'Configured' : 'Not configured'}</span></div>
    <div class="connection-row"><h3>x402 / Base Sepolia</h3><p>${esc(x402.configured ? 'Wallet and merchant settings loaded. Tasks use the x402 client, merchant middleware and facilitator; the controller handles budgets and recovery.' : serverText(x402.reason) || 'Test wallet and merchant addresses are not configured.')}<small>Network:${esc(x402.network || 'eip155:84532')}. Settings checks do not verify balances, connections or transactions. Run the readiness check below.</small></p><span class="status-chip ${x402.configured ? '' : 'status-ready'}">${x402.configured ? 'Configured' : 'Not configured'}</span></div>`;
  handleModes();
  renderMandates();
  renderPreflight();
  updateButtons();
}
function renderPreflight() {
  const result = state.preflight;
  const wallet = result ? result.wallet : state.config?.wallet;
  const address = value => /^0x[0-9a-fA-F]{40}$/.test(value || '') ? value : 'Not configured';
  const checks = result?.checks || {};
  const balance = /^\d+$/.test(checks.chain?.balanceMicros || '') ? money(checks.chain.balanceMicros) : '—';
  const status = !result ? 'Connections and balances not checked' : result.ready ? 'Ready for one test payment' : 'Payment setup incomplete';
  const detail = !result ? 'Click Check connections and balances to get the current state.' : result.ready ? 'The checked balance covers at least one data item. This does not mean a payment has been made or verified.' : 'Complete the setup shown below and check again. Do not create new tasks to resolve unknown payments.';
  const rows = [
    ['facilitator', 'Facilitator', 'Supports x402 v2 / exact / Base Sepolia'],
    ['chain', 'RPC and test USDC', checks.chain?.funded ? `Balance ${balance} test USDC` : `Balance ${balance} test USDC; one data item needs 0.001`],
    ['merchant', 'Paid data API', 'Returned an HTTP 402 quote within the authorization scope'],
  ];
  $('#preflight-status').innerHTML = `<div class="preflight-summary"><span class="status-chip ${result?.ready ? '' : 'status-ready'}">${esc(status)}</span>${result?.checkedAt ? `<time datetime="${esc(result.checkedAt)}">Checked at ${esc(time(result.checkedAt, true))}</time>` : ''}</div><p class="field-hint">${esc(detail)}</p><dl class="wallet-addresses"><div><dt>Payer address</dt><dd>${esc(address(wallet?.payer))}</dd></div><div><dt>Receiver address</dt><dd>${esc(address(wallet?.payTo))}</dd></div><div><dt>Network / asset</dt><dd>Base Sepolia · test USDC</dd></div></dl><ul class="preflight-checks">${rows.map(([key, label, success]) => {
    const check = checks[key];
    const pass = check?.ok && (key !== 'chain' || check.funded);
    const labelText = !check ? 'Not checked' : pass ? 'Pass' : check.ok && key === 'chain' ? 'Low balance' : 'Fail';
    return `<li><strong>${label}</strong><span>${esc(!check ? 'Waiting for connection check' : check.ok ? success : serverText(check.message) || 'Connection check failed. Please try again.')}</span><b class="${pass ? 'good-text' : check ? 'bad-text' : 'muted'}">${labelText}</b></li>`;
  }).join('')}</ul><p class="field-hint">Get test tokens from <a href="https://faucet.circle.com/" target="_blank" rel="noopener noreferrer">Circle faucet</a> Select Base Sepolia and enter the payer address. Only public addresses are shown here.</p>`;
}
async function runPreflight() {
  if (state.preflightBusy) return;
  state.preflightBusy = true;
  $('#preflight-error').hidden = true;
  $('#preflight-status').setAttribute('aria-busy', 'true');
  updateButtons();
  try {
    state.preflight = await api('/api/x402/preflight', { timeout: 45000 });
    renderPreflight();
  } catch (error) { showError('#preflight-error', error); }
  finally {
    state.preflightBusy = false;
    $('#preflight-status').setAttribute('aria-busy', 'false');
    updateButtons();
  }
}
function paymentEvidence(task, payment) {
  const evidence = state.chainEvidence.get(task.id);
  if (evidence?.stale) return undefined;
  return evidence?.payments?.find(item => item.paymentId === payment.id && item.transactionHash === payment.transactionHash);
}
function renderChainEvidence() {
  const task = state.task;
  const node = $('#chain-evidence');
  node.hidden = task?.settlementMode !== 'base-sepolia';
  if (node.hidden) return;
  const evidence = state.chainEvidence.get(task.id);
  const payments = task.payments || [];
  const unknown = task.requests?.filter(request => request.status === 'unknown').length || 0;
  const verified = payments.filter(payment => paymentEvidence(task, payment)?.verified).length;
  const complete = evidence?.verified === true && !evidence.stale && payments.length > 0 && verified === payments.length && unknown === 0;
  const message = evidence?.stale ? 'Task or payment records changed. Verify the saved evidence again; do not pay again.' : !payments.length ? 'No known transaction hash. Recover the original unknown request first; a missing hash does not prove non-payment.' : complete ? 'Payer, receiver and test USDC amount checked through an independent RPC query.' : 'The ledger shows known x402 receipts. Use Verify on-chain for an independent Transfer check.';
  const error = state.evidenceErrors.get(task.id);
  node.innerHTML = `<div class="evidence-heading"><h3>Independent on-chain check</h3><span class="status-chip ${complete ? '' : 'status-ready'}">${evidence?.stale ? 'Evidence needs a new check' : `${verified} / ${payments.length} payments checked`}</span></div><p>${esc(message)}</p>${unknown ? `<p class="bad-text">There are ${unknown} unknown payments; the current evidence cannot rule out other payments.</p>` : ''}${error ? `<p class="bad-text">${esc(error)}</p>` : ''}${evidence?.checkedAt ? `<p class="evidence-time">${evidence.stale ? 'Last checked at' : 'Checked at'} ${esc(time(evidence.checkedAt, true))} · Known transaction hashes only</p>` : ''}${payments.length && evidence?.checkedAt ? `<ul class="evidence-payments">${payments.map(payment => {
    const item = paymentEvidence(task, payment);
    return `<li><strong>${esc(payment.asset)}</strong><span class="${item?.verified ? 'good-text' : 'bad-text'}">${item?.verified ? `RPC verified · ${esc(item.confirmations)} confirmations` : esc(item?.error || 'Payment not yet verified')}</span></li>`;
  }).join('')}</ul>` : ''}`;
}
async function loadChainEvidence(id) {
  if (state.verifyingTaskId === id) return;
  const version = (state.evidenceVersions.get(id) || 0) + 1;
  state.evidenceVersions.set(id, version);
  try {
    const evidence = await api(`/api/tasks/${encodeURIComponent(id)}/chain-evidence`);
    if (state.evidenceVersions.get(id) !== version) return;
    state.chainEvidence.set(id, evidence);
    state.evidenceErrors.delete(id);
  } catch (error) { if (state.evidenceVersions.get(id) === version) state.evidenceErrors.set(id, `Could not load verification records:${errorText(error)}`); }
  if (state.task?.id === id) { renderChainEvidence(); if (state.tab === 'payments') renderTab(); }
}
async function verifyChain() {
  if (!state.task || state.verifying || state.mutation || running(state.task)) return;
  const id = state.task.id;
  const version = (state.evidenceVersions.get(id) || 0) + 1;
  state.evidenceVersions.set(id, version);
  state.verifying = true;
  state.verifyingTaskId = id;
  state.evidenceErrors.delete(id);
  updateButtons();
  try {
    const evidence = await api(`/api/tasks/${encodeURIComponent(id)}/verify-chain`, { method: 'POST', body: '{}', timeout: 180000 });
    if (state.evidenceVersions.get(id) === version) state.chainEvidence.set(id, evidence);
    toast(evidence.verified ? 'Known payment Transfers verified on-chain.' : 'Check finished with unconfirmed records. Review the results; do not pay again.');
  } catch (error) { if (state.evidenceVersions.get(id) === version) state.evidenceErrors.set(id, errorText(error)); }
  finally {
    state.verifying = false;
    state.verifyingTaskId = null;
    if (state.task?.id === id) { renderChainEvidence(); if (state.tab === 'payments') renderTab(); }
    updateButtons();
  }
}
function updateButtons() {
  const isRunning = running(state.task);
  const liveTask = state.task?.settlementMode === 'base-sepolia';
  const unknown = state.task?.requests?.some(request => request.status === 'unknown');
  const liveWithoutMandate = $('#settlement-mode')?.value === 'base-sepolia' && !$('#mandate-id')?.value;
  const waitingBudget = state.task?.status === 'waiting_budget';
  $('#run-task').disabled = !state.config || state.busy || isRunning || waitingBudget || state.mutation || liveWithoutMandate;
  $('#run-task span').textContent = state.busy ? 'Starting…' : isRunning ? 'Running…' : 'Run task';
  $('#revoke-task').disabled = !(isRunning || waitingBudget) || Boolean(state.task?.revokedAt) || state.mutation;
  $('#reconcile-task').disabled = !state.task || state.mutation || state.verifying || isRunning;
  $('#recover-task').hidden = !liveTask;
  $('#recover-task').disabled = !liveTask || !unknown || isRunning || state.mutation || state.verifying;
  $('#recover-task').textContent = state.mutationAction === 'recover' ? 'Recovering…' : 'Recover original request';
  $('#verify-chain').hidden = !liveTask;
  $('#verify-chain').disabled = !liveTask || !state.task?.payments?.some(payment => /^0x[0-9a-fA-F]{64}$/.test(payment.transactionHash || '')) || isRunning || state.mutation || state.verifying;
  $('#verify-chain').textContent = state.verifying ? 'Verifying…' : 'Verify on-chain';
  $('#preflight-x402').disabled = !state.config || state.preflightBusy;
  $('#preflight-x402').textContent = state.preflightBusy ? 'Checking…' : 'Check connections and balances';
  $('#new-task').disabled = state.mutation;
  $('#run-comparison').disabled = !state.config || state.comparing;
  $('#run-comparison').innerHTML = state.comparing ? '<span class="working-dot"></span>Running comparison…' : 'Run comparison<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-5-5 5 5-5 5"/></svg>';
  const link = $('#export-task');
  link.classList.toggle('disabled', !state.task);
  link.setAttribute('aria-disabled', String(!state.task));
  link.tabIndex = state.task ? 0 : -1;
  if (state.task) link.href = `/api/tasks/${encodeURIComponent(state.task.id)}/export?format=json`;
  else link.removeAttribute('href');
}
function renderHistory() {
  $('#task-history').innerHTML = state.tasks.length ? state.tasks.slice(0, 10).map((task) => `<button class="history-item ${state.task?.id === task.id ? 'selected' : ''}" data-task-id="${esc(task.id)}" title="View ${esc(scenarios[task.scenario]?.label || task.scenario)} Task"><span class="history-item-title"><span class="history-main"><i class="history-dot ${esc(task.status)}"></i>${esc(scenarios[task.scenario]?.short || task.scenario || 'Data task')}</span><span class="history-status">${esc(statuses[task.status] || task.status)}</span></span><span class="history-item-sub"><span>${esc(strategies[task.strategy] || task.strategy)}</span><span>${esc(time(task.createdAt))}</span></span></button>`).join('') : '<p class="sidebar-empty">Your tasks will appear here after a run.</p>';
}
async function refreshHistory() {
  state.tasks = await api('/api/tasks');
  if (!Array.isArray(state.tasks)) state.tasks = state.tasks.tasks || [];
  renderHistory();
}
const emptyIcon = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="13" y="9" width="38" height="47" rx="4"/><path d="M23 9v-3h18v3M23 23h18M23 31h18M23 39h10"/><circle cx="45" cy="47" r="9" fill="var(--paper)"/><path d="m41 47 3 3 5-6"/></svg>';
function emptyPanel(title, description, icon = emptyIcon) { return `<div class="empty-state">${icon}<h3>${esc(title)}</h3><p>${esc(description)}</p></div>`; }
function renderTask() {
  const task = state.task;
  const status = $('#task-status');
  status.textContent = statuses[task?.status] || task?.status || 'Ready to start';
  status.className = `status-chip status-${task?.status || 'ready'}`;
  $('#task-meta').innerHTML = task ? `<span class="mode-tag">${esc(scenarios[task.scenario]?.short || task.scenario)}</span><span class="mode-tag">${esc(strategies[task.strategy] || task.strategy)}</span><span class="mode-tag authorization-tag ${task.authorization?.verified ? '' : 'legacy'}">${task.authorization?.verified ? 'EIP-712 verified' : 'Local test authorization'}</span><span class="task-id" title="${esc(task.id)}">${esc(shortId(task.id))} · ${esc(time(task.createdAt, true))}</span>` : '<span>Set up and run a task.</span>';
  const previewBudget = previewBudgetMicros();
  const spent = number(task?.spentMicros), reserved = number(task?.reservedMicros), budget = task ? number(task.budgetMicros) : previewBudget, available = Math.max(0, budget - spent - reserved);
  $('#spent-value').textContent = task ? money(spent) : '0';
  $('#budget-value').textContent = money(budget);
  $('#confirmed-value').textContent = task ? money(spent) : '0';
  $('#reserved-value').textContent = task ? money(reserved) : '0';
  $('#available-value').textContent = money(available);
  const metrics = task?.metrics || {};
  const requestCount = task?.requests?.length || 0;
  const completed = number(metrics.completedUnits ?? metrics.completedAssets ?? task?.requests?.filter((request) => request.status === 'completed' && request.data).length);
  const total = number(metrics.totalUnits ?? metrics.totalAssets ?? task?.units?.length ?? task?.assets?.length);
  const unknown = number(metrics.unknownPayments ?? task?.requests?.filter((request) => request.status === 'unknown').length);
  $('#kpi-delivery').textContent = task ? `${completed} / ${total || requestCount}` : '—';
  $('#kpi-payments').textContent = task ? String(number(metrics.paymentCount ?? task.payments?.length)) : '—';
  $('#kpi-duplicates').textContent = task ? String(number(metrics.duplicatePayments)) : '—';
  $('#kpi-unknown').textContent = task ? String(unknown) : '—';
  $('#kpi-duplicates').classList.toggle('kpi-bad', number(metrics.duplicatePayments) > 0);
  $('#kpi-unknown').classList.toggle('kpi-unknown', unknown > 0);
  const denominator = Math.max(budget, spent + reserved, 1);
  $('#budget-spent').style.width = `${Math.min(100, spent / denominator * 100)}%`;
  $('#budget-reserved').style.width = `${Math.min(100, reserved / denominator * 100)}%`;
  $('#budget-track').classList.toggle('over-budget', spent > budget);
  $('#budget-track').setAttribute('aria-label', task ? `Budget ${money(budget)} USDC, spent ${money(spent)}, Reserved budget ${money(reserved)}, available ${money(available)}` : `Task budget ${money(budget)} USDC, not started`);
  const warning = $('#budget-warning');
  warning.hidden = !(task && (spent > budget || reserved > 0 && !running(task)));
  warning.textContent = spent > budget ? `Known spending exceeds the budget by ${money(spent - budget)} USDC.`
    : task?.settlementMode === 'base-sepolia' ? 'Payment is unknown. Keep checking; release the reservation only after finalized proof of expiry and non-use.'
      : 'Payment is unknown. Its reservation still uses budget.';
  const notice = $('#task-notice');
  const notices = [];
  if (task?.error) notices.push(serverText(task.error));
  if (metrics.waitingRequests) notices.push(`${metrics.waitingRequests} request${number(metrics.waitingRequests) === 1 ? '' : 's'} waiting for budget. Admission is checked again after release.`);
  if (metrics.deliveryDisputes) notices.push(`${metrics.deliveryDisputes} delivery dispute${number(metrics.deliveryDisputes) === 1 ? '' : 's'}. Open Request audit to inspect the evidence.`);
  if (task?.revokedAt) notices.push(`At ${time(task.revokedAt)} new requests stopped. Already admitted payments may still finish; submitted on-chain authorizations are not recalled.`);
  if (task && task.strategy !== 'controlled') notices.push('Comparison strategy: no task budget enforcement. The displayed budget measures overspending; it does not block payments.');
  if (task?.reconciliationWarning) notices.push(serverText(task.reconciliationWarning));
  notice.textContent = notices.join(' ');
  notice.hidden = notices.length === 0;
  $('#event-count').textContent = task?.events?.length || 0;
  $('#request-count').textContent = task?.requests?.length || 0;
  $('#payment-count').textContent = task?.payments?.length || 0;
  const source = task?.workload === 'hours' ? 'Frozen Binance snapshot' : 'Synthetic snapshot';
  $('#observer-footnote').textContent = task?.settlementMode === 'base-sepolia' ? `Payments are from x402 receipts; on-chain evidence is checked separately. Data:${source}.` : `Local simulated merchant ledger. No on-chain transactions. Data:${source}`;
  $('.task-actions').hidden = !task;
  if (state.view !== 'agent') $('#environment-label').textContent = task ? `${task.settlementMode === 'base-sepolia' ? 'Base Sepolia' : 'Simulated payments'} · ${source}` : `${$('#settlement-mode')?.value === 'base-sepolia' ? 'Base Sepolia' : 'Simulated payments'} · ${currentWorkload() === 'hours' ? 'Frozen Binance snapshot' : 'Synthetic snapshot'}`;
  updateButtons();
  renderAuthorizationAudit();
  renderPipeline(task);
  renderTab();
  renderResult();
  renderMetrics();
  renderChainEvidence();
  renderHistory();
}
function auditRequest(request, expanded) {
  const payment = request.paymentStatus;
  const evidence = request.deliveryEvidence;
  const finality = request.finalityEvidence;
  const delivery = { verified:'Delivery verified', disputed:'Delivery disputed', legacy_or_simulated:'Delivered', unconfirmed:'Delivery unconfirmed', not_delivered:'Not delivered' };
  const check = value => `<span class="${value === true ? 'good-text' : value === false ? 'bad-text' : 'muted'}">${value === true ? 'PASS' : value === false ? 'FAIL / MISSING' : 'NOT CHECKED'}</span>`;
  const proof = finality?.finalizedBlock ? `Finalized block checked #${finality.finalizedBlock.number}` : 'No finalized proof yet';
  return `<details class="audit-request${request.deliveryStatus === 'disputed' ? ' audit-disputed' : ''}" data-request-id="${esc(request.id)}" ${expanded ? 'open' : ''}>
    <summary><strong>${esc(request.unitId || request.asset)}</strong>
      <span>${esc(statuses[payment] || statuses[request.status] || request.status)}</span>
      <span>${esc(delivery[request.deliveryStatus] || 'Delivery unconfirmed')}</span></summary>
    <dl class="audit-fields">
      <div><dt>Payment</dt><dd>${esc(statuses[payment] || 'Pending')} · ${money(request.amountMicros)} USDC</dd></div>
      <div><dt>Reserved budget</dt><dd>${money(request.reservedMicros)} USDC</dd></div>
      <div><dt>Returned data</dt><dd>${check(evidence?.dataValid)}</dd></div>
      <div><dt>Signed merchant receipt</dt><dd>${check(evidence?.receiptValid)}</dd></div>
      <div><dt>Data-payment binding</dt><dd>${check(evidence?.bindingValid)}</dd></div>
      <div><dt>On-chain check</dt><dd>${evidence?.simulated ? 'Not applicable (simulation)' : esc(proof)}</dd></div>
      <div><dt>Attempts</dt><dd>${number(request.attempts)}</dd></div>
      <div><dt>Request ID</dt><dd title="${esc(request.logicalId)}">${esc(requestLabel(request.logicalId))}</dd></div>
      ${evidence?.dataHash ? `<div class="audit-hash"><dt>Data hash</dt><dd><code>${esc(evidence.dataHash)}</code></dd></div>` : ''}
    </dl>
    ${evidence?.simulated ? '<p>Simulated evidence from injected test faults.</p>' : ''}
  </details>`;
}
function renderTab() {
  const task = state.task;
  const container = $('#tab-content');
  const expandedEvents = new Set([...container.querySelectorAll('details[open][data-event-id]')].map((node) => node.dataset.eventId));
  const expandedRequests = new Set([...container.querySelectorAll('details[open][data-request-id]')].map(node => node.dataset.requestId));
  const nearBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 45;
  const oldScroll = container.scrollTop;
  if (!task) {
    container.innerHTML = emptyPanel('Ready to start', 'Run records will appear here.');
    return;
  }
  if (state.tab === 'events') {
    const events = task.events || [];
    container.innerHTML = events.length ? `<ol class="event-list">${events.map((event) => {
      const type = String(event.type || 'event');
      const color = /fail|error|denied|blocked/.test(type) ? 'error' : /lost|timeout|fault|revoke|retry|unknown/.test(type) ? 'warning' : /agent|tool|start|created/.test(type) ? 'info' : '';
      const detail = event.details && Object.keys(event.details).length ? `<details class="event-detail" data-event-id="${esc(event.id)}" ${expandedEvents.has(String(event.id)) ? 'open' : ''}><summary>Details</summary><pre>${esc(JSON.stringify(event.details, null, 2))}</pre></details>` : '';
      const message = eventTypes[type] || serverText(event.message) || type;
      const unit = event.details?.unitId || event.details?.asset;
      return `<li class="event-item ${color}"><span class="event-marker"></span><div class="event-body"><p class="event-message">${esc(message)}${unit ? ` · ${esc(unit)}` : ''}</p>${detail}</div><time class="event-time" datetime="${esc(event.at || '')}">${esc(time(event.at))}</time></li>`;
    }).join('')}</ol>` : emptyPanel('Task created', 'Waiting for the first run event.');
    if (running(task) && nearBottom) container.scrollTop = container.scrollHeight;
    else container.scrollTop = oldScroll;
  } else if (state.tab === 'requests') {
    const requests = task.requests || [];
    container.innerHTML = requests.length ? `<div class="audit-list">${requests.map(request => auditRequest(request, expandedRequests.has(request.id))).join('')}</div>`
      : emptyPanel('No data requests yet', 'Payments, budget reservations and delivery evidence appear here after a request.');
    container.scrollTop = oldScroll;
  } else {
    const payments = task.payments || [];
    container.innerHTML = payments.length ? `<div class="table-scroll"><table class="data-table"><thead><tr><th scope="col">Payment / data</th><th scope="col">Amount settled</th><th scope="col">Recorded at</th><th scope="col">Source</th></tr></thead><tbody>${payments.map((payment) => {
      const tx = /^0x[a-fA-F0-9]{64}$/.test(payment.transactionHash || '') ? payment.transactionHash : null;
      return `<tr><td><strong>${esc(payment.unitId || payment.asset || 'Data request')}</strong><span class="request-id" title="${esc(payment.id)}">${esc(String(payment.id || '').includes(':') ? requestLabel(payment.id) : String(payment.id || '').slice(-14))}</span></td><td>${money(payment.amountMicros)}<span class="simulated-label">USDC</span></td><td>${esc(time(payment.settledAt))}</td><td>${tx ? `<a class="payment-link" href="https://sepolia.basescan.org/tx/${encodeURIComponent(tx)}" target="_blank" rel="noopener noreferrer">View transaction</a><span class="simulated-label">${paymentEvidence(task, payment)?.verified ? 'RPC verified' : 'x402 receipt · Not checked'}</span>` : `<span class="simulated-label">${payment.simulated === false ? 'Known payment receipt' : 'Simulated merchant ledger'}</span>`}</td></tr>`;
    }).join('')}</tbody></table></div>` : emptyPanel('No settled payments yet', 'A payment record is created only after merchant-confirmed settlement. A reservation is not a payment.');
  }
}
function renderResult() {
  const task = state.task;
  const result = task?.result;
  const node = $('#task-result');
  if (!result) { node.hidden = true; return; }
  node.hidden = false;
  const assets = Array.isArray(result.assets) ? result.assets : [];
  const hours = task?.workload === 'hours';
  const summary = serverText(typeof result.summary === 'string' ? result.summary : typeof result === 'string' ? result : 'Available data has been summarized.');
  const rows = assets.map((asset) => hours
    ? `<div class="result-asset"><strong>BTC · ${esc(asset.hour ?? '')}</strong><span>$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(number(asset.close ?? asset.price))}</span><span class="${number(asset.change24h) >= 0 ? 'positive' : 'negative'}">${number(asset.change24h) >= 0 ? '+' : ''}${number(asset.change24h).toFixed(3)}% / 1h</span></div>`
    : `<div class="result-asset"><strong>${esc(asset.symbol || asset.asset)}</strong><span>$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(number(asset.price))}</span><span class="${number(asset.change24h) >= 0 ? 'positive' : 'negative'}">${number(asset.change24h) >= 0 ? '+' : ''}${number(asset.change24h).toFixed(2)}% / 24h</span></div>`).join('');
  node.innerHTML = `<div class="result-heading"><h3>Task output</h3></div><p class="result-summary">${esc(summary)}</p>${assets.length ? `<div class="result-data">${rows}</div>` : ''}`;
}
function renderMetrics() {
  const task = state.task;
  $('#metrics-section').hidden = !task?.metrics;
  if (!task?.metrics) return;
  const m = task.metrics;
  const live = task.settlementMode === 'base-sepolia';
  const metrics = [
    { name: live ? 'Known duplicate payments' : 'Duplicate payments', value: `${number(m.duplicatePayments)} payments`, bad: m.duplicatePayments > 0, description: `Extra payments for the same logical request: ${money(m.duplicateMicros)} USDC${live ? '; unknown payments excluded' : ''}` },
    { name: 'Budget difference', value: `${money(m.budgetDeviationMicros)} USDC`, bad: number(m.budgetDeviationMicros) > 0, description: 'Settled amount minus initial budget; negative means budget left' },
    { name: 'Overspending', value: `${money(m.overspendMicros)} USDC`, bad: m.overspendMicros > 0, description: live ? 'Based on known local receipts; unknown payments excluded' : 'Merchant receipts minus budget' },
    { name: 'Delivery progress', value: `${number(m.completedAssets)} / ${number(m.totalAssets) || task.assets?.length || 0}`, bad: false, description: `${number(m.blockedRequests)} requests blocked; controlled stops may leave partial results` },
  ];
  const extras = [
    `<span>${live ? 'Payment receipts' : 'Settlements'} <b>${number(m.paymentCount)}</b></span>`,
    `<span>Admissions after revocation <b class="${number(m.postRevokeAdmissions) ? 'bad-text' : ''}">${number(m.postRevokeAdmissions)}</b></span>`,
    `<span>Delivery dispute <b class="${number(m.deliveryDisputes) ? 'bad-text' : ''}">${number(m.deliveryDisputes)}</b></span>`,
    m.estimatedHumanInterventions != null ? `<span>Estimated reviews needed <b class="${number(m.estimatedHumanInterventions) ? 'bad-text' : ''}">${number(m.estimatedHumanInterventions)}</b></span>` : '',
    m.actualManualActions != null ? `<span>Manual actions <b>${number(m.actualManualActions)}</b></span>` : '',
    `<span>${live ? 'Local receipt difference' : 'Client-merchant difference'} <b class="${number(m.ledgerDifferenceMicros) ? 'bad-text' : ''}">${money(m.ledgerDifferenceMicros)}</b></span>`,
    m.latencyMs != null ? `<span>Duration <b>${(number(m.latencyMs) / 1000).toFixed(2)}s</b></span>` : '',
  ].filter(Boolean).join('');
  $('#task-metrics').innerHTML = metrics.map((metric) => `<div class="metric-item"><p class="metric-label">${metric.name}</p><p class="metric-value ${metric.bad ? 'bad' : ''}">${esc(metric.value)}</p></div>`).join('') + `<div class="metrics-addendum">${extras}</div>`;
}
function setTab(tab, focus = false) {
  if (!['events', 'requests', 'payments'].includes(tab)) return;
  state.tab = tab;
  $$('.tab').forEach((node) => { const active = node.dataset.tab === tab; node.classList.toggle('active', active); node.setAttribute('aria-selected', String(active)); node.tabIndex = active ? 0 : -1; if (active && focus) node.focus(); });
  $('#tab-content').setAttribute('aria-labelledby', `tab-${tab}`);
  $('#tab-content').scrollTop = 0;
  renderTab();
}
function stopPolling() { clearTimeout(state.polling); state.polling = null; }
function schedulePoll() {
  stopPolling();
  if (!tracking(state.task)) return;
  const id = state.task.id;
  state.polling = setTimeout(async () => {
    try {
      const task = await api(`/api/tasks/${encodeURIComponent(id)}`);
      if (state.task?.id !== id) return;
      state.task = task;
      renderTask();
      if (tracking(task)) schedulePoll();
      else { await refreshHistory(); if (task.settlementMode === 'base-sepolia') await loadChainEvidence(id); toast(`Task${statuses[task.status] || 'Finished'}. Review payment and delivery records.`); }
    } catch (error) {
      if (state.task?.id !== id) return;
      showError('#global-error', error);
      state.polling = setTimeout(schedulePoll, 2500);
    }
  }, running(state.task) ? 650 : 5000);
}
async function selectTask(id, scroll = false) {
  const version = ++state.loadVersion;
  try {
    const task = await api(`/api/tasks/${encodeURIComponent(id)}`);
    if (version !== state.loadVersion) return;
    stopPolling();
    state.task = task;
    state.tab = 'events';
    setTab('events');
    renderTask();
    if (task.settlementMode === 'base-sepolia') loadChainEvidence(task.id);
    schedulePoll();
    location.hash = 'workspace';
    if (scroll) $('.task-observer').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { showError('#global-error', error); }
}
async function submitTask(event) {
  event.preventDefault();
  if (state.busy || state.mutation || running(state.task)) return;
  $('#form-error').hidden = true;
  try {
    const workload = currentWorkload();
    const assets = workload === 'hours' ? ['BTC'] : $$('input[name="assets"]:checked').map((input) => input.value);
    if (workload === 'assets' && !assets.length) throw new Error('Choose at least one asset.');
    const prompt = $('#task-prompt').value.trim();
    if (!prompt) throw new Error('Enter a task for the agent.');
    const input = { prompt, assets, workload, budgetMicros: parseMicros($('#budget').value), strategy: $('#strategy').value, scenario: $('#scenario').value, agentMode: $('#agent-mode').value, settlementMode: $('#settlement-mode').value, mandateId: $('#mandate-id').value || 'local-default' };
    const daily = $('#daily-cap')?.value.trim();
    if (daily) input.dailyCapMicros = parseDailyMicros(daily);
    state.busy = true;
    updateButtons();
    state.task = await api('/api/tasks', { method: 'POST', body: JSON.stringify(input) });
    ++state.loadVersion;
    setTab('events');
    renderTask();
    await refreshHistory();
    schedulePoll();
    if (matchMedia('(max-width: 820px)').matches) $('.task-observer').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { showError('#form-error', error); }
  finally { state.busy = false; updateButtons(); }
}
async function mutateTask(action) {
  if (!state.task || state.mutation) return;
  state.mutation = true;
  state.mutationAction = action;
  updateButtons();
  const id = state.task.id;
  try {
    const task = await api(`/api/tasks/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: '{}', timeout: action === 'recover' ? 180000 : 30000 });
    if (state.task?.id === id) { state.task = task; renderTask(); schedulePoll(); }
    await refreshHistory();
    toast(action === 'revoke' ? 'New requests stopped. Already admitted or submitted payments may still finish.' : action === 'recover' ? task.requests?.some(request => request.status === 'unknown') ? 'Recovery is still unknown. Keep the original authorization and reservation.' : 'Original request recovered without a new payment authorization.' : 'Payment checks finished. Task records updated.');
    if (action === 'recover') await loadChainEvidence(id);
  } catch (error) {
    toast(errorText(error));
    if (action === 'recover') {
      try { const task = await api(`/api/tasks/${encodeURIComponent(id)}`); if (state.task?.id === id) { state.task = task; renderTask(); schedulePoll(); } } catch { /* Keep the original recovery error visible. */ }
    }
  }
  finally { state.mutation = false; state.mutationAction = null; updateButtons(); }
}
function merchantTotal(run) {
  const m = run.metrics || {};
  if (m.settledMicros != null) return number(m.settledMicros);
  if (m.merchantSpentMicros != null) return number(m.merchantSpentMicros);
  if (m.merchantTotalMicros != null) return number(m.merchantTotalMicros);
  if (Array.isArray(run.payments)) return run.payments.reduce((sum, payment) => sum + number(payment.amountMicros), 0);
  return number(run.spentMicros) + number(m.ledgerDifferenceMicros);
}
function renderComparisonHistory() {
  $('#comparison-history').innerHTML = state.comparisons.length ? state.comparisons.map((comparison) => `<option value="${esc(comparison.id)}" ${state.comparison?.id === comparison.id ? 'selected' : ''}>${esc(time(comparison.createdAt, true))} · ${esc(scenarios[comparison.scenario]?.short || comparison.scenario)}</option>`).join('') : '<option value="">No completed comparisons</option>';
}
function renderComparison() {
  comparisonOverflowObserver?.disconnect();
  const comparison = state.comparison;
  const node = $('#comparison-result');
  if (state.comparing) {
    node.innerHTML = `<div class="empty-state">${emptyIcon}<h3>Running all three strategies</h3><p>Each strategy uses the same data and fault. Results appear after all runs finish.</p><div class="comparison-progress"><span class="working-dot"></span>Generating results. Keep this page open.</div></div>`;
    return;
  }
  if (!comparison) {
    node.innerHTML = emptyPanel('Compare the controls using run evidence', 'Try Lost response for duplicate payments, then Concurrent requests with a 0.002 USDC budget for budget control.');
    return;
  }
  const runs = comparison.runs || [];
  const budget = number(comparison.budgetMicros);
  const maximum = Math.max(budget, ...runs.map(merchantTotal), 1) * 1.12;
  const controlled = runs.find((run) => run.strategy === 'controlled');
  const baseline = runs.find((run) => run.strategy === 'baseline');
  const rows = runs.map((run) => {
    const m = run.metrics || {};
    return `<tr><td><span class="chart-label"><i class="strategy-marker ${esc(run.strategy)}"></i>${esc(strategies[run.strategy] || run.strategy)}</span></td><td>${number(m.paymentCount)}</td><td class="${number(m.duplicatePayments) ? 'bad-text' : ''}">${number(m.duplicatePayments)} payments</td><td class="${number(m.budgetDeviationMicros) > 0 ? 'bad-text' : ''}">${money(m.budgetDeviationMicros)}</td><td class="${number(m.overspendMicros) ? 'bad-text' : ''}">${money(m.overspendMicros)}</td><td>${number(m.completedAssets)} / ${number(m.totalAssets) || 3}${m.deliveryDisputes ? `<span class="simulated-label bad-text">${number(m.deliveryDisputes)} disputes</span>` : ''}</td><td>${number(m.postRevokeAdmissions)}</td><td><button class="button text-button" data-open-run="${esc(run.id)}">View records</button></td></tr>`;
  }).join('');
  const summary = controlled && baseline ? `Full controller: duplicate payments ${number(controlled.metrics?.duplicatePayments)} payments; overspending ${money(controlled.metrics?.overspendMicros)} USDC; delivered ${number(controlled.metrics?.completedAssets)} / ${number(controlled.metrics?.totalAssets) || 3} data items. Baseline duplicate payments: ${number(baseline.metrics?.duplicatePayments)} payments; overspending ${money(baseline.metrics?.overspendMicros)} USDC.` : 'Metrics use task requests and the separate merchant ledger for this run.';
  node.innerHTML = `<div class="comparison-header"><div><h3>${esc(scenarios[comparison.scenario]?.label || comparison.scenario)}</h3><p>${esc(time(comparison.createdAt, true))} · Test budget ${money(budget)} USDC · Fixed synthetic data</p></div><span class="status-chip">Local simulation results</span></div><div class="comparison-chart"><div class="chart-topline"><strong>Merchant receipts / USDC</strong><span class="chart-budget-legend"><i></i>Task budget ${money(budget)}</span></div>${runs.map((run) => `<div class="chart-row"><span class="chart-label"><i class="strategy-marker ${esc(run.strategy)}"></i>${esc(strategies[run.strategy] || run.strategy)}</span><div class="chart-lane" role="img" aria-label="${esc(strategies[run.strategy])}: Merchant paid ${money(merchantTotal(run))} USDC, Budget ${money(budget)}"><div class="chart-bar ${esc(run.strategy)}" style="width:${Math.min(100, merchantTotal(run) / maximum * 100)}%"></div><span class="chart-budget-line" style="left:${Math.min(100, budget / maximum * 100)}%"></span></div><span class="chart-value">${money(merchantTotal(run))}</span></div>`).join('')}</div><div class="table-scroll"><table class="data-table"><thead><tr><th scope="col">Payment strategy</th><th scope="col">Payments</th><th scope="col">Duplicate payments</th><th scope="col">Budget difference / USDC</th><th scope="col">Overspending / USDC</th><th scope="col">Delivered data</th><th scope="col">Admissions after revocation</th><th scope="col">Action</th></tr></thead><tbody>${rows}</tbody></table></div><p class="comparison-summary">${esc(summary)} Budget difference = Settled amount − Initial budget. Budget or revocation controls may stop a task with partial results.</p>`;
  labelComparisonOverflow();
}
function labelComparisonOverflow() {
  const region = $('#comparison-result .table-scroll');
  if (!region) return;
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', 'Three-strategy metrics table; scroll horizontally');
  region.addEventListener('keydown', (event) => {
    if (event.target !== region || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    region.scrollLeft = event.key === 'Home' ? 0 : event.key === 'End' ? region.scrollWidth : region.scrollLeft + (event.key === 'ArrowRight' ? 120 : -120);
  });
  const hint = document.createElement('p');
  hint.className = 'table-scroll-hint';
  hint.textContent = 'Scroll horizontally for admissions and task records. Use left and right arrow keys when the table is focused.';
  hint.hidden = true;
  region.before(hint);
  const update = () => { hint.hidden = region.scrollWidth <= region.clientWidth + 1; };
  comparisonOverflowObserver = new ResizeObserver(update);
  comparisonOverflowObserver.observe(region);
  update();
}
async function runComparison(event) {
  event.preventDefault();
  if (state.comparing) return;
  $('#compare-error').hidden = true;
  try {
    const input = { scenario: $('#compare-scenario').value, budgetMicros: parseMicros($('#compare-budget').value), assets: ['BTC', 'ETH', 'SOL'], prompt: 'Get BTC, ETH and SOL market snapshots, compare their 24-hour changes, and summarize the results.' };
    state.comparing = true;
    updateButtons();
    renderComparison();
    state.comparison = await api('/api/comparisons', { method: 'POST', body: JSON.stringify(input), timeout: 120000 });
    state.comparisons = await api('/api/comparisons');
    if (!Array.isArray(state.comparisons)) state.comparisons = state.comparisons.comparisons || [];
    renderComparisonHistory();
    await refreshHistory();
    toast('Comparison finished. Open each task to inspect its records.');
  } catch (error) { showError('#compare-error', error); }
  finally { state.comparing = false; updateButtons(); renderComparison(); }
}
async function refreshConfig() {
  state.config = await api('/api/config');
  for (const scenario of state.config.scenarios.filter(item => item.id.startsWith('stress_'))) {
    const copy = stressScenarios[scenario.id];
    scenarios[scenario.id] = { ...scenario, ...(copy || { label: scenario.id, short: scenario.id, description: serverText(scenario.description) }) };
    for (const id of ['scenario', 'compare-scenario']) {
      if ($(`#${id} option[value="${scenario.id}"]`)) continue;
      const option = new Option(scenarios[scenario.id].label, scenario.id);
      option.dataset.simulatedOnly = 'true';
      $(`#${id}`).add(option);
    }
  }
  renderConfig();
  const indicator = $('#server-indicator');
  indicator.className = 'connection-indicator connected';
  indicator.innerHTML = '<i></i>Local server connected';
  $('#global-error').hidden = true;
}
async function initialize() {
  renderTask();
  renderComparison();
  updateView();
  try {
    await refreshConfig();
    const [tasks, comparisons, mandates] = await Promise.all([api('/api/tasks'), api('/api/comparisons'), api('/api/mandates')]);
    state.tasks = Array.isArray(tasks) ? tasks : tasks.tasks || [];
    state.comparisons = Array.isArray(comparisons) ? comparisons : comparisons.comparisons || [];
    state.mandates = Array.isArray(mandates) ? mandates : [];
    renderMandates();
    state.comparison = state.comparisons[0] || null;
    renderHistory();
    renderComparisonHistory();
    renderComparison();
    const pending = state.tasks.find(tracking);
    if (pending) await selectTask(pending.id);
  } catch (error) {
    $('#server-indicator').className = 'connection-indicator offline';
    $('#server-indicator').innerHTML = '<i></i>Local server unavailable';
    showError('#global-error', error);
  }
}
for (const id of ['scenario', 'compare-scenario']) {
  const option = document.createElement('option');
  option.value = 'timeout_after_payment';
  option.textContent = scenarios.timeout_after_payment.label;
  $(`#${id}`).insertBefore(option, $(`#${id} option[value="duplicate"]`));
}
$('#task-form').addEventListener('submit', submitTask);
$('#comparison-form').addEventListener('submit', runComparison);
$('#scenario').addEventListener('change', () => { if ($('#scenario').value === 'concurrent') $('#budget').value = currentWorkload() === 'hours' ? '0.120000' : '0.002'; updateFormHints(); });
$('#workload').addEventListener('change', handleWorkload);
$('#strategy').addEventListener('change', renderExperimentPreview);
$('#budget').addEventListener('input', () => { renderExperimentPreview(); if (!state.task) renderTask(); });
$('#compare-scenario').addEventListener('change', () => { if ($('#compare-scenario').value === 'concurrent') $('#compare-budget').value = '0.002'; });
$$('input[name="assets"]').forEach((node) => node.addEventListener('change', updateFormHints));
$('#agent-mode').addEventListener('change', handleModes);
$('#settlement-mode').addEventListener('change', handleModes);
$('#mandate-id').addEventListener('change', () => { renderMandates(); updateButtons(); });
$('#mandate-file').addEventListener('change', importMandate);
$('#revoke-task').addEventListener('click', () => mutateTask('revoke'));
$('#reconcile-task').addEventListener('click', () => mutateTask('reconcile'));
$('#recover-task').addEventListener('click', () => mutateTask('recover'));
$('#verify-chain').addEventListener('click', verifyChain);
$('#preflight-x402').addEventListener('click', runPreflight);
$('#new-task').addEventListener('click', () => { ++state.loadVersion; stopPolling(); state.task = null; $('#form-error').hidden = true; setTab('events'); renderTask(); $('#task-prompt').focus(); toast('Ready for a new task. Previous records remain in the sidebar.'); });
$('#refresh-history').addEventListener('click', () => refreshHistory().catch((error) => toast(errorText(error))));
$('#mobile-history-toggle').addEventListener('click', () => { const expanded = $('#mobile-history-toggle').getAttribute('aria-expanded') !== 'true'; $('#mobile-history-toggle').setAttribute('aria-expanded', String(expanded)); $('.sidebar').classList.toggle('history-open', expanded); if (expanded) { refreshHistory().catch((error) => toast(errorText(error))); $('.sidebar-history').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } });
$('#task-history').addEventListener('click', (event) => { const button = event.target.closest('[data-task-id]'); if (button) selectTask(button.dataset.taskId, matchMedia('(max-width: 820px)').matches); });
$('.tabs').addEventListener('click', (event) => { const button = event.target.closest('[data-tab]'); if (button) setTab(button.dataset.tab); });
$('#tab-content').addEventListener('click', (event) => { if (!event.target.closest('[data-start-config]')) return; $('#task-prompt').focus(); $('.task-composer').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('.tabs').addEventListener('keydown', (event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const tabs = ['events', 'requests', 'payments']; const index = tabs.indexOf(state.tab); setTab(event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[2] : tabs[(index + (event.key === 'ArrowRight' ? 1 : 2)) % 3], true); });
$('#comparison-history').addEventListener('change', (event) => { state.comparison = state.comparisons.find((item) => item.id === event.target.value) || null; renderComparison(); });
$('#comparison-result').addEventListener('click', (event) => { const button = event.target.closest('[data-open-run]'); if (button) selectTask(button.dataset.openRun, true); });
$('#refresh-config').addEventListener('click', async () => { const button = $('#refresh-config'); button.disabled = true; try { await refreshConfig(); toast('Settings refreshed.'); } catch (error) { showError('#global-error', error); } finally { button.disabled = false; } });
window.addEventListener('hashchange', updateView);
window.addEventListener('beforeunload', stopPolling);
initialize();

function renderAuthorizationAudit() {
  const chain = state.task?.authorization?.chain || [];
  const shortAddress = value => /^0x[0-9a-fA-F]{40}$/.test(value || '') ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
  $('#authorization-chain').innerHTML = chain.length ? `<div class="table-scroll"><table><caption>All amounts in USDC. Parent spending includes child tasks.</caption><thead><tr><th scope="col">Authorization / parent</th><th scope="col">Delegate</th><th scope="col">Budget cap</th><th scope="col">Allocated</th><th scope="col">Spent</th><th scope="col">Reserved</th><th scope="col">Status</th></tr></thead><tbody>${[...chain].reverse().map(item => {
    const delegate = item.hierarchy?.delegate || item.agentId;
    return `<tr><td><strong>${esc(item.id)}</strong><small>${esc(item.hierarchy?.parentId || 'User authorization')}</small></td><td title="${esc(delegate)}">${esc(shortAddress(delegate))}</td><td>${item.budget ? money(item.budget.capMicros) : '—'}</td><td>${money(item.budget?.allocatedMicros)}</td><td>${money(item.budget?.spentMicros)}</td><td>${money(item.budget?.reservedMicros)}</td><td title="${esc(item.expiresAt || '')}">${item.effectiveRevoked ? 'Revoked' : item.expiresAt ? `Until ${esc(time(item.expiresAt, true))}` : 'No expiry set'}</td></tr>`;
  }).join('')}</tbody></table></div>` : '<p>Select a task with a signed authorization to view its chain.</p>';
  const filter = $('#audit-filter').value;
  const tasks = new Map(state.tasks.map(task => [task.id,task]));
  if (state.task) tasks.set(state.task.id,state.task);
  const rows = [...tasks.values()].flatMap(task => (task.requests || []).filter(request => {
    const status = request.deliveryStatus === 'disputed' ? 'disputed' : request.status;
    return ['unknown','waiting_budget','disputed'].includes(status) && (filter === 'all' || filter === status);
  }).map(request => `<div><button class="button text-button" data-audit-task="${esc(task.id)}">${esc(task.id)} · ${esc(request.unitId || request.asset)}</button>${auditRequest(request,false)}</div>`));
  const openRequests = new Set([...$('#audit-exceptions').querySelectorAll('details[open][data-request-id]')].map(node => node.dataset.requestId));
  $('#audit-exceptions').innerHTML = rows.join('') || '<p>No matching issues in task history.</p>';
  for (const node of $('#audit-exceptions').querySelectorAll('details[data-request-id]')) node.open = openRequests.has(node.dataset.requestId);
}
$('#audit-filter').addEventListener('change',renderAuthorizationAudit);
$('#audit-exceptions').addEventListener('click',event => {
  const button=event.target.closest('[data-audit-task]');
  if (button) selectTask(button.dataset.auditTask,true);
});
