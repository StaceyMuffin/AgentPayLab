const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const state = { config: null, mandates: [], task: null, tasks: [], comparisons: [], comparison: null, tab: 'events', view: 'workspace', polling: null, busy: false, comparing: false, mutation: false, mutationAction: null, verifying: false, verifyingTaskId: null, preflight: null, preflightBusy: false, chainEvidence: new Map(), evidenceErrors: new Map(), evidenceVersions: new Map(), loadVersion: 0 };
let comparisonOverflowObserver;
const scenarios = {
  normal: { label: '正常执行', short: '正常执行', description: '正常完成付款与交付。' },
  lost_response: { label: '响应丢失后的重试', short: '响应丢失', description: '结算后丢失响应，检查是否重复付款。' },
  timeout_after_payment: { label: '付款后超时', short: '付款后超时', description: '付款后超时，检查能否安全恢复。' },
  duplicate: { label: '重复提交相同请求', short: '重复提交', description: '重复请求，检查是否重复付款。' },
  concurrent: { label: '并发请求与预算竞争', short: '并发请求', description: '并发争用预算，检查是否超支。' },
  revoke_pending: { label: '付款途中撤销任务', short: '途中撤销', description: '停止新请求，保留已获准付款。' },
};
const strategies = { controlled: '完整控制器', idempotent: '仅请求幂等', baseline: '逐次付款基线' };
const workloads = {
  assets: { label: '3 资产快照', priceMicros: 1000, defaultBudget: '0.005', units: 3 },
  hours: { label: '24 小时历史 K 线', priceMicros: 10000, defaultBudget: '0.240000', units: 24 },
};
const currentWorkload = () => $('#workload')?.value === 'hours' ? 'hours' : 'assets';
const statuses = { queued: '等待执行', running: '正在执行', completed: '已完成', partial: '部分完成', revoked: '已停止新请求', failed: '执行失败', interrupted: '执行中断', ready: '等待开始', blocked: '已阻止', reserved: '已预留', pending: '等待结算', settled: '已结算', delivered: '已交付', succeeded: '已完成', fulfilled: '已完成', retrying: '正在重试', unknown: '结果未知', payment_unknown: '付款待确认', settlement_pending: '结算待确认', denied: '未获准', cached: '复用结果', paid: '已付款', failed_unsubmitted: '未提交付款' };
const eventTypes = { task_created: '任务创建', task_started: '任务开始', task_completed: '任务完成', task_finished: '任务结束', task_failed: '执行失败', agent_started: 'Agent 执行', agent_tool_call: '工具调用', agent_response: 'Agent 回复', request_created: '数据请求', request_started: '开始请求', payment_reserved: '预算预留', budget_reserved: '预算预留', payment_settled: '付款结算', merchant_settled: '商户收款', response_lost: '故障注入', response_timeout: '响应超时', retry: '重试', request_retry: '重试', request_blocked: '请求阻止', budget_blocked: '预算不足', task_revoked: '停止新请求', revoked: '停止新请求', reconciled: '账本对账', reconcile: '账本对账', idempotent_hit: '幂等命中', cache_hit: '结果复用', data_delivered: '数据交付', request_completed: '请求完成', fault_injected: '故障注入' };
Object.assign(eventTypes, { created: '任务创建', started: '任务开始', finished: '任务结束', failed: '执行失败', interrupted: '执行中断', admitted: '付款准入', delivered: '数据交付', settled: '结算成功', blocked_revoked: '撤销阻止', blocked_budget: '预算阻止', payment_required_simulated: '模拟付款要求', payment_required: 'x402 付款要求', payment_timeout: '付款后超时', payment_unknown: '付款待确认', payment_failed: '付款失败', deduplicated: '请求去重', tool_call: '工具调用', parallel: '并发执行', duplicate_injected: '重复请求注入' });
Object.assign(eventTypes, { x402_challenge: '收到 HTTP 402', x402_quote_validated: '报价已校验', x402_authorization_saved: '授权已保存', x402_authorization_reused: '复用原签名', x402_submitted: '提交支付授权', x402_settlement_received: '收到结算回执', x402_response_discarded: 'HTTP 响应故障', x402_cached_result: '读取已付结果', recovery_started: '恢复原请求', recovery_success: '恢复成功', recovery_failed: '恢复仍未确认', recovery_finished: '恢复结束' });
Object.assign(eventTypes, { blocked_per_tx_cap: '单笔上限阻止', blocked_daily_cap: '日限额阻止', authorization_state_checked: '链上授权状态', authorization_probe_failed: '授权状态探测失败', manual_recovery: '手动恢复' });
Object.assign(eventTypes, { mandate_revoked: '签名授权撤销', blocked_mandate: '签名授权阻止' });
Object.assign(statuses, { waiting_budget: '等待预算', expired_unpaid: '过期未扣款', disputed: '交付有争议', unpaid: '未付款', created: '等待准入', admitted: '已获准', paying: '付款中' });
Object.assign(eventTypes, { waiting_budget: '等待预算', reservation_closed: '预留已解除', authorization_expired_unpaid: '授权过期未使用', late_settlement_confirmed: '迟到结算已确认', finality_probe_failed: '链上对账暂未完成', delivery_dispute_opened: '交付争议' });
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
  return new Intl.DateTimeFormat('zh-CN', full ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date);
};
function parseMicros(value) {
  const clean = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) throw new Error('请输入最多 6 位小数的非负 USDC 金额。');
  const [whole, decimal = ''] = clean.split('.');
  const amount = Number(whole) * 1e6 + Number(decimal.padEnd(6, '0'));
  if (!Number.isSafeInteger(amount) || amount > 1000000) throw new Error('第一版实验预算范围为 0 至 1 USDC。');
  return amount;
}
function parseDailyMicros(value) {
  const clean = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) throw new Error('请输入最多 6 位小数的非负 USDC 金额。');
  const [whole, decimal = ''] = clean.split('.');
  const amount = Number(whole) * 1e6 + Number(decimal.padEnd(6, '0'));
  if (!Number.isSafeInteger(amount) || amount > 1000000000) throw new Error('日限额范围为 0 至 1000 USDC。');
  return amount;
}
async function api(path, options = {}) {
  const { timeout = 30000, ...request } = options;
  const response = await fetch(path, { ...request, headers: { 'Content-Type': 'application/json', ...request.headers }, signal: AbortSignal.timeout(timeout) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `服务返回错误（${response.status}），请稍后重试。`);
  return payload;
}
function errorText(error) {
  if (error?.name === 'TimeoutError') return '等待服务响应超时。请刷新任务记录查看实际状态，勿重复付款。';
  if (error instanceof TypeError && /fetch|network|load/i.test(error.message)) return '无法连接本地服务，请确认项目已经启动，再刷新页面。';
  return error?.message || '操作未完成，请重试。';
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
  $('#breadcrumb').textContent = `项目 / ${{ agent: 'Agent 对话', workspace: '实验工作台', compare: '对照实验', connections: '接入说明' }[state.view]}`;
  if (state.view === 'agent') $('#environment-label').textContent = 'Qwen · Base Sepolia 测试资产';
  else {
    const live = state.task ? state.task.settlementMode === 'base-sepolia' : $('#settlement-mode').value === 'base-sepolia';
    const workload = state.task?.workload || currentWorkload();
    $('#environment-label').textContent = `${live ? 'Base Sepolia' : '模拟结算'} · ${workload === 'hours' ? '冻结 Binance 快照' : '合成快照'}`;
  }
  document.title = `${{ agent: 'Agent 对话', workspace: '实验工作台', compare: '对照实验', connections: '接入说明' }[state.view]} · AgentPay Lab`;
}
function updateFormHints() {
  const workload = currentWorkload();
  const hours = workload === 'hours';
  const count = hours ? 24 : $$('input[name="assets"]:checked').length;
  const price = state.config?.[hours ? 'hourPriceMicros' : 'priceMicros'] || workloads[workload].priceMicros;
  $('#budget-hint').textContent = hours
    ? `24 根共 ${money(24 * price)} USDC`
    : `${count} 份共 ${money(count * price)} USDC`;
  const live = $('#settlement-mode').value === 'base-sepolia';
  const model = $('#agent-mode').value === 'bailian';
  for (const option of $$('#scenario option[data-simulated-only]')) option.disabled = live;
  if ($('#scenario').selectedOptions[0]?.disabled) $('#scenario').value = 'normal';
  const scenario = $('#scenario').value;
  const faultHint = scenario === 'lost_response' ? '在实际 x402 HTTP 结算响应返回后丢弃响应，再复用原签名恢复。' : scenario === 'timeout_after_payment' ? '在实际 HTTP 结算响应边界注入受控超时，再恢复原请求；此场景不测量链上延迟。' : scenarios[scenario]?.description || '';
  const hoursHint = hours && scenario === 'concurrent' ? '24 根 K 线同时请求。建议预算 0.12 USDC，观察只有 12 根获准。' : hours ? '24 根 BTC-USD 小时 K 线来自冻结的 Binance 快照；故障按每第 5 根注入。' : '';
  $('#scenario-description').textContent = model ? '百炼通过受控工具获取数据。真实模型仅开放正常场景，故障实验使用确定性脚本。' : live ? `${faultHint} 测试网固定使用完整控制器。` : (hoursHint || scenarios[scenario]?.description || '');
  $('#scenario').disabled = model;
  $('#strategy').disabled = live;
  $('#agent-mode').disabled = hours;
  if (hours) $('#agent-mode').value = 'scripted';
  $$('input[name="assets"]').forEach((node) => { node.disabled = hours; });
  $('#settlement-hint').innerHTML = live ? 'Base Sepolia 测试 USDC。' : '本地模拟，不上链。';
  $('#mode-summary').textContent = `${hours ? '小时线' : model ? 'Qwen' : '脚本'} · ${live ? '测试网' : '模拟'}`;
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
  const source = workload === 'hours' ? '冻结 Binance 快照' : '合成快照';
  if (state.view !== 'agent') $('#environment-label').textContent = `${live ? 'Base Sepolia' : '模拟结算'} · ${source}`;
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
  const options = [`<option value="local-default" ${live ? 'disabled' : ''}>本地实验授权（未签名）</option>`];
  for (const mandate of state.mandates) {
    const valid = mandateCompatible(mandate);
    options.push(`<option value="${esc(mandate.id)}" ${valid ? '' : 'disabled'}>${esc(mandate.id)} · ${valid ? '签名已验证' : mandate.revokedAt ? '已撤销' : '与当前模式不匹配'}</option>`);
  }
  if (live && !compatible.length) options.unshift('<option value="" selected>需导入匹配的签名授权</option>');
  select.innerHTML = options.join('');
  if ([...select.options].some(option => option.value === previous && !option.disabled)) select.value = previous;
  else if (compatible.length) select.value = compatible[0].id;
  else if (!live) select.value = 'local-default';
  const selected = state.mandates.find(mandate => mandate.id === select.value);
  $('#mandate-hint').textContent = selected
    ? `已验证 · 单次 ${money(selected.perCallCapMicros)} / 任务 ${money(selected.taskCapMicros)} USDC`
    : live ? '测试网必须先导入与网络、收款人和 Agent 匹配的签名授权。' : '本地授权仅用于模拟对照；可导入签名授权展示完整链路。';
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
    toast(revocationId ? '签名撤销验证通过；后续新请求将被拒绝。' : 'EIP-712 授权签名验证通过并已导入。');
  } catch (error) { showError('#form-error', error); }
  finally { event.target.value = ''; updateButtons(); }
}
function renderConfig() {
  const { bailian = {}, x402 = {} } = state.config?.adapters || {};
  const bailianOption = $('#agent-mode option[value="bailian"]');
  bailianOption.disabled = !bailian.configured;
  bailianOption.textContent = bailian.configured ? `阿里云百炼 · ${bailian.model || 'Qwen'}` : '阿里云百炼 / Qwen（待配置）';
  const chainOption = $('#settlement-mode option[value="base-sepolia"]');
  chainOption.disabled = !x402.configured;
  chainOption.textContent = x402.configured ? 'Base Sepolia 测试网' : 'Base Sepolia（待配置钱包）';
  if (!bailian.configured) $('#agent-mode').value = 'scripted';
  if (!x402.configured) $('#settlement-mode').value = 'simulated';
  $('#connection-status').innerHTML = `<div class="connection-row"><h3>本地实验引擎</h3><p>确定性任务脚本、固定合成市场数据、SQLite 账本与可重复故障注入。<small>模拟支付不调用链上合约，不产生真实交易。</small></p><span class="status-chip">可直接使用</span></div>
    <div class="connection-row"><h3>阿里云百炼 / Qwen</h3><p>${esc(bailian.configured ? `已读取模型配置：${bailian.model || 'Qwen'}。任务会通过工具调用访问受控数据接口。` : bailian.reason || '尚未配置 DASHSCOPE_API_KEY。配置后可让百炼模型通过工具调用访问受控数据接口。')}<small>${bailian.verified ? '服务已验证。' : '配置状态仅检查服务端设置，不代表模型调用已经验证成功。'}</small></p><span class="status-chip ${bailian.configured ? '' : 'status-ready'}">${bailian.configured ? '已配置' : '未配置'}</span></div>
    <div class="connection-row"><h3>x402 / Base Sepolia</h3><p>${esc(x402.configured ? '已读取测试钱包与商户配置。任务通过官方 x402 客户端、商户中间件与 facilitator 付款，完整控制器负责预算与恢复。' : x402.reason || '尚未配置测试钱包和商户地址。')}<small>网络：${esc(x402.network || 'eip155:84532')}。配置检查不验证余额、服务连接或实际交易；请执行下方准备检查。</small></p><span class="status-chip ${x402.configured ? '' : 'status-ready'}">${x402.configured ? '已配置' : '未配置'}</span></div>`;
  handleModes();
  renderMandates();
  renderPreflight();
  updateButtons();
}
function renderPreflight() {
  const result = state.preflight;
  const wallet = result ? result.wallet : state.config?.wallet;
  const address = value => /^0x[0-9a-fA-F]{40}$/.test(value || '') ? value : '尚未配置';
  const checks = result?.checks || {};
  const balance = /^\d+$/.test(checks.chain?.balanceMicros || '') ? money(checks.chain.balanceMicros) : '—';
  const status = !result ? '尚未检查连接与余额' : result.ready ? '可开始单笔测试付款' : '付款准备尚未完成';
  const detail = !result ? '配置已读取后，点击「检查连接与余额」获取当前状态。' : result.ready ? '检查时余额至少可购一份数据；这不代表已经发生或核验了链上付款。' : '根据下方检查结果补齐条件，再重新检查。不要通过重复创建任务排查未知付款。';
  const rows = [
    ['facilitator', 'Facilitator', '支持 x402 v2 / exact / Base Sepolia'],
    ['chain', 'RPC 与测试 USDC', checks.chain?.funded ? `余额 ${balance} 测试 USDC` : `余额 ${balance} 测试 USDC，单份数据需要 0.001`],
    ['merchant', '付费数据 API', '已返回符合授权范围的 HTTP 402 报价'],
  ];
  $('#preflight-status').innerHTML = `<div class="preflight-summary"><span class="status-chip ${result?.ready ? '' : 'status-ready'}">${esc(status)}</span>${result?.checkedAt ? `<time datetime="${esc(result.checkedAt)}">检查于 ${esc(time(result.checkedAt, true))}</time>` : ''}</div><p class="field-hint">${esc(detail)}</p><dl class="wallet-addresses"><div><dt>付款地址</dt><dd>${esc(address(wallet?.payer))}</dd></div><div><dt>收款地址</dt><dd>${esc(address(wallet?.payTo))}</dd></div><div><dt>网络 / 资产</dt><dd>Base Sepolia · 测试 USDC</dd></div></dl><ul class="preflight-checks">${rows.map(([key, label, success]) => {
    const check = checks[key];
    const pass = check?.ok && (key !== 'chain' || check.funded);
    const labelText = !check ? '未检查' : pass ? '通过' : check.ok && key === 'chain' ? '余额不足' : '未通过';
    return `<li><strong>${label}</strong><span>${esc(!check ? '等待连接检查' : check.ok ? success : check.message || '连接检查未通过，请稍后重试。')}</span><b class="${pass ? 'good-text' : check ? 'bad-text' : 'muted'}">${labelText}</b></li>`;
  }).join('')}</ul><p class="field-hint">需要测试币时，可到 <a href="https://faucet.circle.com/" target="_blank" rel="noopener noreferrer">Circle faucet</a> 选择 Base Sepolia 并填写付款地址。此处仅展示公开地址。</p>`;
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
  const message = evidence?.stale ? '任务状态或付款记录已变化，保存的证据需重新核验。请点击「核验链上交易」，不要重新付款。' : !payments.length ? '暂无已知交易哈希。未知付款请先恢复原请求，不能据此认定未付款。' : complete ? '已通过独立 RPC 核对测试 USDC 的付款人、收款人及金额。' : '付款流水是本地已知 x402 回执。点击「核验链上交易」独立查询链上 Transfer。';
  const error = state.evidenceErrors.get(task.id);
  node.innerHTML = `<div class="evidence-heading"><h3>独立链上核验</h3><span class="status-chip ${complete ? '' : 'status-ready'}">${evidence?.stale ? '证据需重新核验' : `${verified} / ${payments.length} 笔已核验`}</span></div><p>${esc(message)}</p>${unknown ? `<p class="bad-text">仍有 ${unknown} 个未知付款请求，当前证据不能排除其他付款。</p>` : ''}${error ? `<p class="bad-text">${esc(error)}</p>` : ''}${evidence?.checkedAt ? `<p class="evidence-time">${evidence.stale ? '上次核验于' : '核验于'} ${esc(time(evidence.checkedAt, true))} · 仅覆盖已有交易哈希</p>` : ''}${payments.length && evidence?.checkedAt ? `<ul class="evidence-payments">${payments.map(payment => {
    const item = paymentEvidence(task, payment);
    return `<li><strong>${esc(payment.asset)}</strong><span class="${item?.verified ? 'good-text' : 'bad-text'}">${item?.verified ? `RPC 已核验 · ${esc(item.confirmations)} 个确认` : esc(item?.error || '该付款尚未核验')}</span></li>`;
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
  } catch (error) { if (state.evidenceVersions.get(id) === version) state.evidenceErrors.set(id, `读取核验记录失败：${errorText(error)}`); }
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
    toast(evidence.verified ? '已知付款的链上 Transfer 核验通过。' : '核验已结束，仍有未确认记录；请查看结果，不要重新付款。');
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
  $('#run-task span').textContent = state.busy ? '正在启动…' : isRunning ? '实验运行中' : '开始实验';
  $('#revoke-task').disabled = !(isRunning || waitingBudget) || Boolean(state.task?.revokedAt) || state.mutation;
  $('#reconcile-task').disabled = !state.task || state.mutation || state.verifying || isRunning;
  $('#recover-task').hidden = !liveTask;
  $('#recover-task').disabled = !liveTask || !unknown || isRunning || state.mutation || state.verifying;
  $('#recover-task').textContent = state.mutationAction === 'recover' ? '正在恢复…' : '恢复原请求';
  $('#verify-chain').hidden = !liveTask;
  $('#verify-chain').disabled = !liveTask || !state.task?.payments?.some(payment => /^0x[0-9a-fA-F]{64}$/.test(payment.transactionHash || '')) || isRunning || state.mutation || state.verifying;
  $('#verify-chain').textContent = state.verifying ? '正在核验…' : '核验链上交易';
  $('#preflight-x402').disabled = !state.config || state.preflightBusy;
  $('#preflight-x402').textContent = state.preflightBusy ? '正在检查…' : '检查连接与余额';
  $('#new-task').disabled = state.mutation;
  $('#run-comparison').disabled = !state.config || state.comparing;
  $('#run-comparison').innerHTML = state.comparing ? '<span class="working-dot"></span>正在运行三组实验…' : '运行三组对照<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-5-5 5 5-5 5"/></svg>';
  const link = $('#export-task');
  link.classList.toggle('disabled', !state.task);
  link.setAttribute('aria-disabled', String(!state.task));
  link.tabIndex = state.task ? 0 : -1;
  if (state.task) link.href = `/api/tasks/${encodeURIComponent(state.task.id)}/export?format=json`;
  else link.removeAttribute('href');
}
function renderHistory() {
  $('#task-history').innerHTML = state.tasks.length ? state.tasks.slice(0, 10).map((task) => `<button class="history-item ${state.task?.id === task.id ? 'selected' : ''}" data-task-id="${esc(task.id)}" title="查看 ${esc(scenarios[task.scenario]?.label || task.scenario)} 任务"><span class="history-item-title"><span class="history-main"><i class="history-dot ${esc(task.status)}"></i>${esc(scenarios[task.scenario]?.short || task.scenario || '数据任务')}</span><span class="history-status">${esc(statuses[task.status] || task.status)}</span></span><span class="history-item-sub"><span>${esc(strategies[task.strategy] || task.strategy)}</span><span>${esc(time(task.createdAt))}</span></span></button>`).join('') : '<p class="sidebar-empty">运行后，任务会保存在这里。</p>';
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
  status.textContent = statuses[task?.status] || task?.status || '等待开始';
  status.className = `status-chip status-${task?.status || 'ready'}`;
  $('#task-meta').innerHTML = task ? `<span class="mode-tag">${esc(scenarios[task.scenario]?.short || task.scenario)}</span><span class="mode-tag">${esc(strategies[task.strategy] || task.strategy)}</span><span class="mode-tag authorization-tag ${task.authorization?.verified ? '' : 'legacy'}">${task.authorization?.verified ? 'EIP-712 已验证' : '本地实验授权'}</span><span class="task-id" title="${esc(task.id)}">${esc(shortId(task.id))} · ${esc(time(task.createdAt, true))}</span>` : '<span>配置完成后开始实验。</span>';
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
  $('#budget-track').setAttribute('aria-label', task ? `预算 ${money(budget)} USDC，已记录支出 ${money(spent)}，预算预留 ${money(reserved)}，可用 ${money(available)}` : `任务预算 ${money(budget)} USDC，尚未开始实验`);
  const warning = $('#budget-warning');
  warning.hidden = !(task && (spent > budget || reserved > 0 && !running(task)));
  warning.textContent = spent > budget ? `客户端已确认支出超出预算 ${money(spent - budget)} USDC。`
    : task?.settlementMode === 'base-sepolia' ? '付款待确认。系统继续对账，确认原授权过期且未使用后释放预留。'
      : '付款待确认，预留金额仍占用预算。';
  const notice = $('#task-notice');
  const notices = [];
  if (task?.error) notices.push(String(task.error));
  if (metrics.waitingRequests) notices.push(`${metrics.waitingRequests} 个请求等待预算，释放预留后会重新检查准入条件。`);
  if (metrics.deliveryDisputes) notices.push(`${metrics.deliveryDisputes} 个请求存在交付争议，可在「请求审计」查看证据。`);
  if (task?.revokedAt) notices.push(`已于 ${time(task.revokedAt)} 停止新请求。此前获准的付款仍可能完成；这不是撤回已经提交的链上授权。`);
  if (task && task.strategy !== 'controlled') notices.push('当前为对照策略：没有任务总预算控制。界面的预算用于测量超支，不会自动阻止付款。');
  if (task?.reconciliationWarning) notices.push(task.reconciliationWarning);
  notice.textContent = notices.join(' ');
  notice.hidden = notices.length === 0;
  $('#event-count').textContent = task?.events?.length || 0;
  $('#request-count').textContent = task?.requests?.length || 0;
  $('#payment-count').textContent = task?.payments?.length || 0;
  const source = task?.workload === 'hours' ? '冻结 Binance 快照' : '合成快照';
  $('#observer-footnote').textContent = task?.settlementMode === 'base-sepolia' ? `付款记录来自 x402 回执；独立链上证据另行核验。数据源：${source}。` : `本地模拟商户账本 · 不产生链上交易 · 数据源：${source}`;
  $('.task-actions').hidden = !task;
  if (state.view !== 'agent') $('#environment-label').textContent = task ? `${task.settlementMode === 'base-sepolia' ? 'Base Sepolia' : '模拟结算'} · ${source}` : `${$('#settlement-mode')?.value === 'base-sepolia' ? 'Base Sepolia' : '模拟结算'} · ${currentWorkload() === 'hours' ? '冻结 Binance 快照' : '合成快照'}`;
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
  const delivery = { verified:'交付已验证', disputed:'交付有争议', legacy_or_simulated:'已交付', unconfirmed:'交付待确认', not_delivered:'未交付' };
  const check = value => value === true ? '通过' : value === false ? '缺失或未通过' : '未核验';
  const proof = finality?.finalizedBlock ? `已查最终确认区块 #${finality.finalizedBlock.number}` : '暂无最终确认凭证';
  return `<details class="audit-request${request.deliveryStatus === 'disputed' ? ' audit-disputed' : ''}" data-request-id="${esc(request.id)}" ${expanded ? 'open' : ''}>
    <summary><strong>${esc(request.unitId || request.asset)}</strong>
      <span>${esc(statuses[request.status] || request.status)}</span>
      <span>${esc(delivery[request.deliveryStatus] || '交付待确认')}</span></summary>
    <dl class="audit-fields">
      <div><dt>付款</dt><dd>${esc(statuses[payment] || '待确认')} · ${money(request.amountMicros)} USDC</dd></div>
      <div><dt>预算预留</dt><dd>${money(request.reservedMicros)} USDC</dd></div>
      <div><dt>返回数据</dt><dd>${check(evidence?.dataValid)}</dd></div>
      <div><dt>商户签名收据</dt><dd>${check(evidence?.receiptValid)}</dd></div>
      <div><dt>数据与付款绑定</dt><dd>${check(evidence?.bindingValid)}</dd></div>
      <div><dt>链上对账</dt><dd>${esc(proof)}</dd></div>
      <div><dt>请求尝试</dt><dd>${number(request.attempts)} 次</dd></div>
      <div><dt>请求编号</dt><dd title="${esc(request.logicalId)}">${esc(requestLabel(request.logicalId))}</dd></div>
      ${evidence?.dataHash ? `<div class="audit-hash"><dt>数据摘要</dt><dd><code>${esc(evidence.dataHash)}</code></dd></div>` : ''}
    </dl>
    ${evidence?.simulated ? '<p>以上为实验注入的模拟证据。</p>' : ''}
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
    container.innerHTML = emptyPanel('等待开始', '运行记录会显示在这里。');
    return;
  }
  if (state.tab === 'events') {
    const events = task.events || [];
    container.innerHTML = events.length ? `<ol class="event-list">${events.map((event) => {
      const type = String(event.type || 'event');
      const color = /fail|error|denied|blocked/.test(type) ? 'error' : /lost|timeout|fault|revoke|retry|unknown/.test(type) ? 'warning' : /agent|tool|start|created/.test(type) ? 'info' : '';
      const detail = event.details && Object.keys(event.details).length ? `<details class="event-detail" data-event-id="${esc(event.id)}" ${expandedEvents.has(String(event.id)) ? 'open' : ''}><summary>详情</summary><pre>${esc(JSON.stringify(event.details, null, 2))}</pre></details>` : '';
      return `<li class="event-item ${color}"><span class="event-marker"></span><div class="event-body"><p class="event-message">${esc(event.message || eventTypes[type] || type)}</p>${detail}</div><time class="event-time" datetime="${esc(event.at || '')}">${esc(time(event.at))}</time></li>`;
    }).join('')}</ol>` : emptyPanel('任务已经创建', '正在等待第一条执行记录。');
    if (running(task) && nearBottom) container.scrollTop = container.scrollHeight;
    else container.scrollTop = oldScroll;
  } else if (state.tab === 'requests') {
    const requests = task.requests || [];
    container.innerHTML = requests.length ? `<div class="audit-list">${requests.map(request => auditRequest(request, expandedRequests.has(request.id))).join('')}</div>`
      : emptyPanel('还没有数据请求', '发起请求后，这里会显示付款、预算预留与交付证据。');
    container.scrollTop = oldScroll;
  } else {
    const payments = task.payments || [];
    container.innerHTML = payments.length ? `<div class="table-scroll"><table class="data-table"><thead><tr><th scope="col">付款 / 数据</th><th scope="col">结算金额</th><th scope="col">记录时间</th><th scope="col">来源</th></tr></thead><tbody>${payments.map((payment) => {
      const tx = /^0x[a-fA-F0-9]{64}$/.test(payment.transactionHash || '') ? payment.transactionHash : null;
      return `<tr><td><strong>${esc(payment.unitId || payment.asset || '数据请求')}</strong><span class="request-id" title="${esc(payment.id)}">${esc(String(payment.id || '').includes(':') ? requestLabel(payment.id) : String(payment.id || '').slice(-14))}</span></td><td>${money(payment.amountMicros)}<span class="simulated-label">USDC</span></td><td>${esc(time(payment.settledAt))}</td><td>${tx ? `<a class="payment-link" href="https://sepolia.basescan.org/tx/${encodeURIComponent(tx)}" target="_blank" rel="noopener noreferrer">查看链上交易</a><span class="simulated-label">${paymentEvidence(task, payment)?.verified ? 'RPC 已核验' : 'x402 回执 · 尚未核验'}</span>` : `<span class="simulated-label">${payment.simulated === false ? '已知付款回执' : '模拟商户账本'}</span>`}</td></tr>`;
    }).join('')}</tbody></table></div>` : emptyPanel('还没有已结算付款', '只有商户确认结算后才会生成付款记录；预算预留不等于已经付款。');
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
  const summary = typeof result.summary === 'string' ? result.summary : typeof result === 'string' ? result : '已完成当前可用数据的汇总。';
  const rows = assets.map((asset) => hours
    ? `<div class="result-asset"><strong>BTC · ${esc(asset.hour ?? '')}</strong><span>$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(number(asset.close ?? asset.price))}</span><span class="${number(asset.change24h) >= 0 ? 'positive' : 'negative'}">${number(asset.change24h) >= 0 ? '+' : ''}${number(asset.change24h).toFixed(3)}% / 1h</span></div>`
    : `<div class="result-asset"><strong>${esc(asset.symbol || asset.asset)}</strong><span>$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(number(asset.price))}</span><span class="${number(asset.change24h) >= 0 ? 'positive' : 'negative'}">${number(asset.change24h) >= 0 ? '+' : ''}${number(asset.change24h).toFixed(2)}% / 24h</span></div>`).join('');
  node.innerHTML = `<div class="result-heading"><h3>任务输出</h3></div><p class="result-summary">${esc(summary)}</p>${assets.length ? `<div class="result-data">${rows}</div>` : ''}`;
}
function renderMetrics() {
  const task = state.task;
  $('#metrics-section').hidden = !task?.metrics;
  if (!task?.metrics) return;
  const m = task.metrics;
  const live = task.settlementMode === 'base-sepolia';
  const metrics = [
    { name: live ? '已知重复付款' : '重复付款', value: `${number(m.duplicatePayments)} 笔`, bad: m.duplicatePayments > 0, description: `同一逻辑请求的额外付款 ${money(m.duplicateMicros)} USDC${live ? '；不包含未知付款' : ''}` },
    { name: '预算偏差', value: `${money(m.budgetDeviationMicros)} USDC`, bad: number(m.budgetDeviationMicros) > 0, description: '已结算金额减初始任务预算；负数表示预算余量' },
    { name: '超出任务预算', value: `${money(m.overspendMicros)} USDC`, bad: m.overspendMicros > 0, description: live ? '按本地已知付款回执计算，未知付款未计入' : '按商户实际收款与预算的差额计算' },
    { name: '数据交付进度', value: `${number(m.completedAssets)} / ${number(m.totalAssets) || task.assets?.length || 0}`, bad: false, description: `${number(m.blockedRequests)} 次请求被阻止；受控停止可产生部分结果` },
  ];
  const extras = [
    `<span>${live ? '付款回执' : '结算'} <b>${number(m.paymentCount)}</b></span>`,
    `<span>撤销后准入 <b class="${number(m.postRevokeAdmissions) ? 'bad-text' : ''}">${number(m.postRevokeAdmissions)}</b></span>`,
    `<span>交付争议 <b class="${number(m.deliveryDisputes) ? 'bad-text' : ''}">${number(m.deliveryDisputes)}</b></span>`,
    m.estimatedHumanInterventions != null ? `<span>预计需处理 <b class="${number(m.estimatedHumanInterventions) ? 'bad-text' : ''}">${number(m.estimatedHumanInterventions)}</b></span>` : '',
    m.actualManualActions != null ? `<span>实际人工操作 <b>${number(m.actualManualActions)}</b></span>` : '',
    `<span>${live ? '本地回执账差' : '客户端与商户账差'} <b class="${number(m.ledgerDifferenceMicros) ? 'bad-text' : ''}">${money(m.ledgerDifferenceMicros)}</b></span>`,
    m.latencyMs != null ? `<span>耗时 <b>${(number(m.latencyMs) / 1000).toFixed(2)}s</b></span>` : '',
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
      else { await refreshHistory(); if (task.settlementMode === 'base-sepolia') await loadChainEvidence(id); toast(`任务${statuses[task.status] || '已结束'}，可查看付款与交付记录。`); }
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
    if (workload === 'assets' && !assets.length) throw new Error('请至少选择一种需要获取的数据。');
    const prompt = $('#task-prompt').value.trim();
    if (!prompt) throw new Error('请填写给 Agent 的任务。');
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
    toast(action === 'revoke' ? '已停止新请求；此前获准或提交的付款仍可能完成。' : action === 'recover' ? task.requests?.some(request => request.status === 'unknown') ? '本次恢复仍未确认，原授权与预算预留继续保留。' : '原请求已恢复，没有新增付款授权。' : '账本核对已完成，结果已更新到任务记录。');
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
  $('#comparison-history').innerHTML = state.comparisons.length ? state.comparisons.map((comparison) => `<option value="${esc(comparison.id)}" ${state.comparison?.id === comparison.id ? 'selected' : ''}>${esc(time(comparison.createdAt, true))} · ${esc(scenarios[comparison.scenario]?.short || comparison.scenario)}</option>`).join('') : '<option value="">暂无已完成实验</option>';
}
function renderComparison() {
  comparisonOverflowObserver?.disconnect();
  const comparison = state.comparison;
  const node = $('#comparison-result');
  if (state.comparing) {
    node.innerHTML = `<div class="empty-state">${emptyIcon}<h3>正在实际运行三组策略</h3><p>相同数据、相同故障，分别记录每组的请求与结算。完成后会显示实测结果。</p><div class="comparison-progress"><span class="working-dot"></span>结果正在生成，请保持页面打开</div></div>`;
    return;
  }
  if (!comparison) {
    node.innerHTML = emptyPanel('让策略差异出现在证据里', '先运行「响应丢失」观察重复付款，再用 0.002 USDC 的预算运行「并发请求」，比较总预算控制。');
    return;
  }
  const runs = comparison.runs || [];
  const budget = number(comparison.budgetMicros);
  const maximum = Math.max(budget, ...runs.map(merchantTotal), 1) * 1.12;
  const controlled = runs.find((run) => run.strategy === 'controlled');
  const baseline = runs.find((run) => run.strategy === 'baseline');
  const rows = runs.map((run) => {
    const m = run.metrics || {};
    return `<tr><td><span class="chart-label"><i class="strategy-marker ${esc(run.strategy)}"></i>${esc(strategies[run.strategy] || run.strategy)}</span></td><td>${number(m.paymentCount)}</td><td class="${number(m.duplicatePayments) ? 'bad-text' : ''}">${number(m.duplicatePayments)} 笔</td><td class="${number(m.budgetDeviationMicros) > 0 ? 'bad-text' : ''}">${money(m.budgetDeviationMicros)}</td><td class="${number(m.overspendMicros) ? 'bad-text' : ''}">${money(m.overspendMicros)}</td><td>${number(m.completedAssets)} / ${number(m.totalAssets) || 3}${m.deliveryDisputes ? `<span class="simulated-label bad-text">${number(m.deliveryDisputes)} 项争议</span>` : ''}</td><td>${number(m.postRevokeAdmissions)}</td><td><button class="button text-button" data-open-run="${esc(run.id)}">查看记录</button></td></tr>`;
  }).join('');
  const summary = controlled && baseline ? `本轮完整控制器：重复付款 ${number(controlled.metrics?.duplicatePayments)} 笔，超支 ${money(controlled.metrics?.overspendMicros)} USDC，交付 ${number(controlled.metrics?.completedAssets)} / ${number(controlled.metrics?.totalAssets) || 3} 份数据。逐次付款基线：重复付款 ${number(baseline.metrics?.duplicatePayments)} 笔，超支 ${money(baseline.metrics?.overspendMicros)} USDC。` : '以上指标根据本轮任务请求与独立商户账本计算。';
  node.innerHTML = `<div class="comparison-header"><div><h3>${esc(scenarios[comparison.scenario]?.label || comparison.scenario)}</h3><p>${esc(time(comparison.createdAt, true))} · 统一预算 ${money(budget)} USDC · 固定合成数据</p></div><span class="status-chip">本地模拟结果</span></div><div class="comparison-chart"><div class="chart-topline"><strong>商户实际收款 / USDC</strong><span class="chart-budget-legend"><i></i>任务预算 ${money(budget)}</span></div>${runs.map((run) => `<div class="chart-row"><span class="chart-label"><i class="strategy-marker ${esc(run.strategy)}"></i>${esc(strategies[run.strategy] || run.strategy)}</span><div class="chart-lane" role="img" aria-label="${esc(strategies[run.strategy])}：商户收款 ${money(merchantTotal(run))} USDC，预算 ${money(budget)}"><div class="chart-bar ${esc(run.strategy)}" style="width:${Math.min(100, merchantTotal(run) / maximum * 100)}%"></div><span class="chart-budget-line" style="left:${Math.min(100, budget / maximum * 100)}%"></span></div><span class="chart-value">${money(merchantTotal(run))}</span></div>`).join('')}</div><div class="table-scroll"><table class="data-table"><thead><tr><th scope="col">支付策略</th><th scope="col">付款数</th><th scope="col">重复付款</th><th scope="col">预算偏差 / USDC</th><th scope="col">超支 / USDC</th><th scope="col">交付数据</th><th scope="col">撤销后准入</th><th scope="col">操作</th></tr></thead><tbody>${rows}</tbody></table></div><p class="comparison-summary">${esc(summary)} 预算偏差 = 已结算金额 − 初始预算；部分完成可能是预算或撤销策略主动停止的结果。</p>`;
  labelComparisonOverflow();
}
function labelComparisonOverflow() {
  const region = $('#comparison-result .table-scroll');
  if (!region) return;
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', '三种策略指标表，可横向滚动');
  region.addEventListener('keydown', (event) => {
    if (event.target !== region || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    region.scrollLeft = event.key === 'Home' ? 0 : event.key === 'End' ? region.scrollWidth : region.scrollLeft + (event.key === 'ArrowRight' ? 120 : -120);
  });
  const hint = document.createElement('p');
  hint.className = 'table-scroll-hint';
  hint.textContent = '横向滚动查看撤销准入与任务记录；聚焦表格后可用左右方向键。';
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
    const input = { scenario: $('#compare-scenario').value, budgetMicros: parseMicros($('#compare-budget').value), assets: ['BTC', 'ETH', 'SOL'], prompt: '获取 BTC、ETH、SOL 的市场快照，比较 24 小时变化，并总结数据结果。' };
    state.comparing = true;
    updateButtons();
    renderComparison();
    state.comparison = await api('/api/comparisons', { method: 'POST', body: JSON.stringify(input), timeout: 120000 });
    state.comparisons = await api('/api/comparisons');
    if (!Array.isArray(state.comparisons)) state.comparisons = state.comparisons.comparisons || [];
    renderComparisonHistory();
    await refreshHistory();
    toast('三组实验已完成，可以逐项查看任务记录。');
  } catch (error) { showError('#compare-error', error); }
  finally { state.comparing = false; updateButtons(); renderComparison(); }
}
async function refreshConfig() {
  state.config = await api('/api/config');
  for (const scenario of state.config.scenarios.filter(item => item.id.startsWith('stress_'))) {
    scenarios[scenario.id] = { ...scenario, short:scenario.label };
    for (const id of ['scenario', 'compare-scenario']) {
      if ($(`#${id} option[value="${scenario.id}"]`)) continue;
      const option = new Option(scenario.label, scenario.id);
      option.dataset.simulatedOnly = 'true';
      $(`#${id}`).add(option);
    }
  }
  renderConfig();
  const indicator = $('#server-indicator');
  indicator.className = 'connection-indicator connected';
  indicator.innerHTML = '<i></i>本地服务已连接';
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
    $('#server-indicator').innerHTML = '<i></i>本地服务暂不可用';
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
$('#new-task').addEventListener('click', () => { ++state.loadVersion; stopPolling(); state.task = null; $('#form-error').hidden = true; setTab('events'); renderTask(); $('#task-prompt').focus(); toast('已进入新任务配置；历史记录仍保存在左侧。'); });
$('#refresh-history').addEventListener('click', () => refreshHistory().catch((error) => toast(errorText(error))));
$('#mobile-history-toggle').addEventListener('click', () => { const expanded = $('#mobile-history-toggle').getAttribute('aria-expanded') !== 'true'; $('#mobile-history-toggle').setAttribute('aria-expanded', String(expanded)); $('.sidebar').classList.toggle('history-open', expanded); if (expanded) { refreshHistory().catch((error) => toast(errorText(error))); $('.sidebar-history').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } });
$('#task-history').addEventListener('click', (event) => { const button = event.target.closest('[data-task-id]'); if (button) selectTask(button.dataset.taskId, matchMedia('(max-width: 820px)').matches); });
$('.tabs').addEventListener('click', (event) => { const button = event.target.closest('[data-tab]'); if (button) setTab(button.dataset.tab); });
$('#tab-content').addEventListener('click', (event) => { if (!event.target.closest('[data-start-config]')) return; $('#task-prompt').focus(); $('.task-composer').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('.tabs').addEventListener('keydown', (event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const tabs = ['events', 'requests', 'payments']; const index = tabs.indexOf(state.tab); setTab(event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[2] : tabs[(index + (event.key === 'ArrowRight' ? 1 : 2)) % 3], true); });
$('#comparison-history').addEventListener('change', (event) => { state.comparison = state.comparisons.find((item) => item.id === event.target.value) || null; renderComparison(); });
$('#comparison-result').addEventListener('click', (event) => { const button = event.target.closest('[data-open-run]'); if (button) selectTask(button.dataset.openRun, true); });
$('#refresh-config').addEventListener('click', async () => { const button = $('#refresh-config'); button.disabled = true; try { await refreshConfig(); toast('配置状态已刷新。'); } catch (error) { showError('#global-error', error); } finally { button.disabled = false; } });
window.addEventListener('hashchange', updateView);
window.addEventListener('beforeunload', stopPolling);
initialize();

function renderAuthorizationAudit() {
  const chain = state.task?.authorization?.chain || [];
  $('#authorization-chain').innerHTML = chain.length ? `<table><thead><tr><th>授权 / 父级</th><th>受托地址</th><th>累计上限</th><th>分配给下级</th><th>累计支出</th><th>在途预留</th><th>状态</th></tr></thead><tbody>${[...chain].reverse().map(item => `<tr><td>${esc(item.id)} / ${esc(item.hierarchy?.parentId || '用户授权')}</td><td>${esc(item.hierarchy?.delegate || item.agentId)}</td><td>${item.budget ? money(item.budget.capMicros) : '单层授权'}</td><td>${money(item.budget?.allocatedMicros)}</td><td>${money(item.budget?.spentMicros)}</td><td>${money(item.budget?.reservedMicros)}</td><td>${item.effectiveRevoked ? '已撤销' : '有效期截止 '+esc(item.expiresAt || '')}</td></tr>`).join('')}</tbody></table>` : '<p>选择已导入签名授权的任务后查看授权链。</p>';
  const filter = $('#audit-filter').value;
  const tasks = new Map(state.tasks.map(task => [task.id,task]));
  if (state.task) tasks.set(state.task.id,state.task);
  const rows = [...tasks.values()].flatMap(task => (task.requests || []).filter(request => {
    const status = request.deliveryStatus === 'disputed' ? 'disputed' : request.status;
    return ['unknown','waiting_budget','disputed'].includes(status) && (filter === 'all' || filter === status);
  }).map(request => `<div><button class="button text-button" data-audit-task="${esc(task.id)}">${esc(task.id)} · ${esc(request.unitId || request.asset)}</button>${auditRequest(request,false)}</div>`));
  $('#audit-exceptions').innerHTML = rows.join('') || '<p>当前历史记录中没有匹配异常。</p>';
}
$('#audit-filter').addEventListener('change',renderAuthorizationAudit);
$('#audit-exceptions').addEventListener('click',event => {
  const button=event.target.closest('[data-audit-task]');
  if (button) selectTask(button.dataset.auditTask,true);
});
