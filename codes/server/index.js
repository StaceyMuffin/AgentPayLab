import express from 'express';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createEngine } from './engine.js';
import { getAdapterStatus, runOpenAIAgent, runBailianAgent, purchaseLiveData, lookupAuthorization, deriveAuthorization } from './adapters.js';
import { checkTestnet, publicWallet, probeAuthorization, reconcileFinalizedAuthorization, verifyTestnetPayment } from './chain.js';
import { WORKLOADS, resolveWorkload } from './workloads.js';
import { isStressScenario, STRESS_SCENARIOS } from './stress.js';
import { createPaymentService } from './payment-service.js';
import { createAgentRuntime } from './agent-runtime.js';
import { createAgentRouter } from './agent-http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unknownPaymentCount = task => task.metrics?.unknownPayments
  ?? task.requests?.filter(request => request.status === 'unknown').length ?? 0;
const SCENARIOS = [
  { id: 'normal', label: '正常支付', description: '完整获取三份数据并形成分析。' },
  { id: 'lost_response', label: '付款后响应丢失', description: '商家已记账，客户端未收到结果，触发重试。' },
  { id: 'timeout_after_payment', label: '付款后超时', description: '在结算后的响应边界注入客户端超时；不用于测量链上延迟。' },
  { id: 'duplicate', label: '重复提交', description: '同一份数据被再次请求，检查是否重复付款。' },
  { id: 'concurrent', label: '并发争用预算', description: '同时请求三份数据；建议预算设为 0.002 USDC。' },
  { id: 'revoke_pending', label: '在途撤销', description: '自动在首笔付款在途时撤销；观察后续请求是否被阻止。' },
  ...STRESS_SCENARIOS,
];
const STRATEGIES = [
  { id: 'baseline', label: '逐次付款', description: '应用层不做业务幂等和任务总预算控制。' },
  { id: 'idempotent', label: '仅幂等', description: '同一逻辑请求复用付款，但没有任务总预算控制。' },
  { id: 'controlled', label: '任务控制器', description: '幂等、原子预算预留、撤销与对账。' },
];

export function validateTask(input, { comparison = false, adapters = getAdapterStatus() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请提交任务参数。');
  const prompt = input.prompt ?? '获取 BTC、ETH、SOL 的合成市场数据，比较价格和 24 小时变化。';
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) throw new Error('任务描述需要 1–4000 个字符。');
  const workload = input.workload ?? 'assets';
  if (!WORKLOADS.some(item => item.id === workload)) throw new Error('未知实验负载。');
  const assets = workload === 'hours' ? ['BTC'] : (input.assets ?? ['BTC', 'ETH', 'SOL']);
  if (!Array.isArray(assets) || !assets.length || assets.length > 3 || new Set(assets).size !== assets.length || assets.some(a => !['BTC','ETH','SOL'].includes(a))) throw new Error('请选择 BTC、ETH、SOL 中至少一种资产，不可重复。');
  let resolved;
  try { resolved = resolveWorkload({ workload, assets, hours: input.hours }); }
  catch (error) { throw new Error(error.message); }
  const budgetMicros = input.budgetMicros ?? resolved.defaultBudgetMicros;
  if (!Number.isSafeInteger(budgetMicros) || budgetMicros < 0 || budgetMicros > 1000000) throw new Error('预算应为 0–1 USDC，最多保留六位小数。');
  const priceMicros = resolved.priceMicros;
  const perTxCapMicros = input.perTxCapMicros ?? priceMicros;
  if (!Number.isSafeInteger(perTxCapMicros) || perTxCapMicros < 0 || perTxCapMicros > 1000000) throw new Error('单笔上限应为 0–1 USDC 之间的整数微单位。');
  const dailyCapMicros = input.dailyCapMicros ?? 100000000;
  if (!Number.isSafeInteger(dailyCapMicros) || dailyCapMicros < 0 || dailyCapMicros > 1000000000) throw new Error('日限额应为 0–1000 USDC 之间的整数微单位。');
  const mandateId = input.mandateId ?? 'local-default';
  if (typeof mandateId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(mandateId)) throw new Error('mandate 标识只能使用小写字母、数字和连字符。');
  const faultRate = input.faultRate ?? null;
  if (faultRate !== null && (!Number.isFinite(faultRate) || faultRate < 0 || faultRate > 1)) throw new Error('故障比例须为 0–1 之间的数。');
  const faultSeed = input.faultSeed ?? 1;
  if (!Number.isSafeInteger(faultSeed) || faultSeed < 0 || faultSeed > 0xffffffff) throw new Error('故障种子须为 0–4294967295 的整数。');
  const strategy = input.strategy ?? 'controlled';
  const scenario = input.scenario ?? 'normal';
  if (!STRATEGIES.some(s => s.id === strategy)) throw new Error('未知控制策略。');
  if (!SCENARIOS.some(s => s.id === scenario)) throw new Error('未知故障场景。');
  const agentMode = comparison ? 'scripted' : (input.agentMode ?? 'scripted');
  const settlementMode = comparison ? 'simulated' : (input.settlementMode ?? 'simulated');
  if (!['scripted', 'bailian', 'openai'].includes(agentMode)) throw new Error('未知 Agent 模式。');
  if (!['simulated', 'base-sepolia'].includes(settlementMode)) throw new Error('未知结算模式。');
  if (settlementMode !== 'simulated' && isStressScenario(scenario)) throw new Error('新增压力场景仅支持本地模拟结算。');
  if (agentMode === 'openai' && !adapters.openai.configured) throw new Error('尚未配置 OPENAI_API_KEY。请在本地 .env 配置后重启。');
  if (agentMode === 'bailian' && !adapters.bailian?.configured) throw new Error(adapters.bailian?.reason || '尚未配置 DASHSCOPE_API_KEY。请在本地 .env 配置阿里云百炼后重启。');
  if (agentMode !== 'scripted' && scenario !== 'normal') throw new Error('真实 LLM 第一版支持正常场景；故障对照请使用脚本规划器，以保持工作负载一致。');
  if (agentMode !== 'scripted' && workload !== 'assets') throw new Error('真实 LLM 目前只支持 3 资产负载。');
  if (settlementMode === 'base-sepolia' && !adapters.x402.configured) throw new Error(adapters.x402.reason || '尚未配置测试网付款。');
  // Weak baseline authorization remains confined to the simulation.
  if (settlementMode === 'base-sepolia' && strategy !== 'controlled') throw new Error('测试网接入仅支持完整任务控制器；弱对照策略请使用模拟结算。');
  return { prompt: prompt.trim(), assets, units: resolved.units.map(unit => unit.id), workload, hours: resolved.hours,
    snapshotId: resolved.snapshotId, priceMicros, budgetMicros, perTxCapMicros, dailyCapMicros, mandateId,
    strategy, scenario, agentMode, settlementMode, faultRate, faultSeed };
}

export function createApp({ engine, agentRuntime, payments, adapterStatus = getAdapterStatus, preflight = checkTestnet, verifyPayment = verifyTestnetPayment, walletInfo = publicWallet, evidenceDir = path.join(ROOT,'data/chain-evidence') } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname)) return res.status(403).json({error:'请使用本机 localhost 或 127.0.0.1 地址。'});
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      if (req.get('sec-fetch-site') === 'cross-site' || (origin && origin !== `${req.protocol}://${req.get('host')}`)) return res.status(403).json({error:'仅允许从本地实验台发起此操作。'});
    }
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use('/api/agent', createAgentRouter({runtime:agentRuntime,payments,adapterStatus}));
  app.get('/api/config', (_req,res) => res.json({ name: 'AgentPay Lab', version: '0.5.0', priceMicros:1000, hourPriceMicros:10000, defaultBudgetMicros:5000, defaultDailyCapMicros:100000000, assets:['BTC','ETH','SOL'], workloads:WORKLOADS, scenarios:SCENARIOS, strategies:STRATEGIES, adapters:adapterStatus(), dataSource:'synthetic', liveScope:'controlled-all-scenarios', mandateDomain:{name:'AgentPay Lab',version:'1',chainId:84532}, signedMandateRequiredForLive:true, wallet:walletInfo() }));
  let preflightRunning;
  app.get('/api/x402/preflight', async (_req,res,next) => {
    try { preflightRunning ||= preflight().finally(() => { preflightRunning = null; }); res.json(await preflightRunning); }
    catch (error) { next(error); }
  });
  app.get('/api/mandates', (_req,res) => res.json(engine.listMandates?.() || []));
  app.post('/api/mandates', async (req,res,next) => {
    try { res.status(201).json(await engine.registerMandate(req.body)); }
    catch (error) { next(error); }
  });
  app.get('/api/mandates/:id', (req,res,next) => {
    try { res.json(engine.getMandate(req.params.id)); }
    catch (error) { next(error); }
  });
  app.post('/api/mandates/:id/revoke', async (req,res,next) => {
    try { res.json(await engine.revokeMandate(req.params.id, req.body)); }
    catch (error) { next(error); }
  });
  app.get('/api/tasks', (_req,res) => res.json(engine.listTasks()));
  app.post('/api/tasks', (req,res,next) => {
    try {
      const input = validateTask(req.body, { adapters: adapterStatus() });
      if (engine.listTasks().filter(t => ['queued','running'].includes(t.status)).length >= 8) return res.status(429).json({error:'已有 8 个任务运行中，请等待完成后再试。'});
      res.status(201).json(engine.createTask(input));
    } catch(e) { e.status = 400; next(e); }
  });
  const getTask = (req,res,next) => {
    const task = engine.getTask(req.params.id);
    if (!task) return res.status(404).json({error:'未找到该任务。'});
    req.task = task; next();
  };
  app.get('/api/tasks/:id', getTask, (req,res) => res.json(req.task));
  app.get('/api/tasks/:id/fees', getTask, (req,res) => res.json(engine.getTaskFees(req.params.id)));
  app.post('/api/tasks/:id/revoke', getTask, (req,res) => res.json(engine.revokeTask(req.params.id)));
  app.post('/api/tasks/:id/reconcile', getTask, async (req,res) => res.json(await engine.reconcileTask(req.params.id)));
  app.post('/api/tasks/:id/recover', getTask, async (req,res) => res.json(await engine.recoverTask(req.params.id)));
  const evidenceFile = id => path.join(evidenceDir, `${encodeURIComponent(id)}.json`);
  const evidenceStamp = task => JSON.stringify({status:task.status, payments:(task.payments || []).map(p=>[p.id,p.transactionHash]), unknown:(task.requests || []).filter(r=>r.status==='unknown').map(r=>r.id)});
  app.get('/api/tasks/:id/chain-evidence', getTask, (req,res) => {
    const filename = evidenceFile(req.params.id);
    const saved = existsSync(filename) ? JSON.parse(readFileSync(filename,'utf8')) : null;
    const stale = saved && saved.taskStamp !== evidenceStamp(req.task);
    res.json(saved ? {...saved,stale:Boolean(stale),verified:saved.verified && !stale} : { taskId:req.params.id, payments:[], verified:false, unknownPayments:unknownPaymentCount(req.task) });
  });
  app.post('/api/tasks/:id/verify-chain', getTask, async (req,res) => {
    if (req.task.settlementMode !== 'base-sepolia') return res.status(400).json({error:'模拟付款没有链上交易可核验。'});
    if (['queued','running'].includes(req.task.status)) return res.status(409).json({error:'请等待任务或恢复结束后再核验链上付款。'});
    const wallet = walletInfo();
    const payments = [];
    const usedProofs = new Set();
    for (const payment of req.task.payments || []) {
      try {
        // Prefer the authorization actually used by this historical payment.
        const events = req.task.events || [];
        const authorizationId = events.find(e=>e.type==='settled' && e.details?.paymentId===payment.id)?.details?.authorizationId;
        const payer = events.find(e=>e.type==='x402_authorization_saved' && e.details?.paymentId===authorizationId)?.details?.payer || wallet?.payer;
        const payTo = events.find(e=>e.type==='x402_quote_validated' && e.details?.paymentId===authorizationId)?.details?.payTo || wallet?.payTo;
        let transactionHash = payment.transactionHash;
        let discovered = false;
        if (!transactionHash && payment.nonce && payer) {
          const probe = await probeAuthorization({ payer, nonce: payment.nonce });
          transactionHash = probe.transactionHash;
          discovered = Boolean(transactionHash);
        }
        if (!transactionHash) throw new Error('没有可核验的交易哈希。');
        const evidence = await verifyPayment({transactionHash,payer,payTo,amountMicros:payment.amountMicros});
        const proof = `${evidence.transactionHash}:${evidence.logIndex}`.toLowerCase();
        if (usedProofs.has(proof)) throw new Error('同一链上 Transfer 不能证明两笔付款。');
        usedProofs.add(proof);
        payments.push({paymentId:payment.id,discovered,...evidence});
      }
      catch { payments.push({paymentId:payment.id,transactionHash:payment.transactionHash,verified:false,error:'RPC 核验未通过：未能确认匹配的测试 USDC Transfer。可稍后重试核验，不要重新付款。'}); }
    }
    const unknownPayments = unknownPaymentCount(req.task);
    const taskStamp = evidenceStamp(req.task);
    const stale = taskStamp !== evidenceStamp(engine.getTask(req.task.id));
    if (!stale) engine.recordNetworkFees(req.task.id, payments);
    const result = {_中文说明:'这是单个真实任务的 Base Sepolia 链上核验证据，记录匹配付款人、收款人、代币和金额的 Transfer；它不证明未知付款不存在。',taskId:req.task.id,checkedAt:new Date().toISOString(),payments,unknownPayments,taskStamp,stale,verified:!stale && payments.length>0 && payments.every(p=>p.verified) && unknownPayments===0,scope:'仅核验已有交易哈希；不证明未知付款不存在。'};
    mkdirSync(evidenceDir,{recursive:true});
    writeFileSync(evidenceFile(req.task.id),JSON.stringify(result,null,2));
    res.json(result);
  });
  app.get('/api/tasks/:id/export', getTask, (req,res) => {
    const task = req.task;
    const filename = `agentpay-${task.id}`;
    if (req.query.format === 'csv') {
      const escape = value => `"${String(value ?? '').replace(/"/g,'""')}"`;
      const rows = [['task_id','strategy','scenario','settlement_mode','status','budget_micros','spent_micros',...Object.keys(task.metrics || {})], [task.id,task.strategy,task.scenario,task.settlementMode,task.status,task.budgetMicros,task.spentMicros,...Object.values(task.metrics || {})]];
      res.type('text/csv').attachment(`${filename}.csv`).send('\uFEFF' + rows.map(r => r.map(escape).join(',')).join('\r\n'));
    } else res.type('application/json').attachment(`${filename}.json`).send(JSON.stringify({
      _中文说明:'这是 AgentPay Lab 单个任务的导出记录，包含配置、请求、支付、事件、结果与指标；模拟和真实链字段必须按 settlementMode 区分。',
      ...task,
      fees: engine.getTaskFees(task.id),
    },null,2));
  });
  app.get('/api/comparisons', (_req,res) => res.json(engine.listComparisons()));
  let comparisonRunning = false;
  app.post('/api/comparisons', async (req,res,next) => {
    if (comparisonRunning) return res.status(409).json({error:'对照实验正在运行，请等待本轮结束。'});
    try {
      const input = validateTask(req.body, { comparison:true, adapters:adapterStatus() });
      comparisonRunning = true;
      res.status(201).json(await engine.runComparison(input));
    } catch(e) { e.status ||= 400; next(e); }
    finally { comparisonRunning = false; }
  });
  app.use('/vendor/manrope', express.static(path.join(ROOT,'node_modules/@fontsource/manrope'), { maxAge:'7d' }));
  app.use(express.static(path.join(ROOT,'public')));
  app.use('/api', (_req,res) => res.status(404).json({error:'接口不存在。'}));
  app.use((error,_req,res,_next) => {
    const status = error.status || 500;
    if (status >= 500) console.error('[server]', error.message);
    res.status(status).json({error: status >= 500 ? '操作未完成，请查看本地终端日志后重试。' : error.message});
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  mkdirSync(path.join(ROOT,'data'), {recursive:true});
  const status = getAdapterStatus();
  const agentRunner = status.bailian?.configured || status.openai.configured
    ? options => options.agentMode === 'bailian' ? runBailianAgent(options) : runOpenAIAgent(options)
    : undefined;
  const liveProbe = status.x402.configured
    ? async input => {
        let authorization;
        try {
          authorization = lookupAuthorization(input);
        } catch (error) {
          if (!['AUTHORIZATION_NOT_FOUND', 'AUTHORIZATION_INVALID'].includes(error.code)) throw error;
          authorization = deriveAuthorization(input);
        }
        return probeAuthorization({ payer: authorization.payer, nonce: authorization.nonce });
      }
    : undefined;
  const liveFinalityProbe = status.x402.configured ? async input => reconcileFinalizedAuthorization({
    authorization: lookupAuthorization(input), transactionHint:input.transactionHint,
  }) : undefined;
  const engine = createEngine({dbPath:process.env.DATABASE_PATH || path.join(ROOT,'data/lab.sqlite'),stepDelayMs:Number(process.env.STEP_DELAY_MS || 450),agentRunner,livePurchase:status.x402.configured ? purchaseLiveData : undefined,liveProbe,liveFinalityProbe});
  const payments = createPaymentService({dbPath:path.join(ROOT,'data/agent-payments.sqlite'),reconcileIntervalMs:15000});
  const agentRuntime = createAgentRuntime({payments,dbPath:path.join(ROOT,'data/agent-conversations.sqlite')});
  const app = createApp({engine,agentRuntime,payments});
  const port = Number(process.env.PORT || 4317);
  const server = app.listen(port,'127.0.0.1',() => console.log(`AgentPay Lab\nLocal: http://127.0.0.1:${port}\nAgent: /#agent（Qwen + Base Sepolia）\n实验: /#workspace（保留独立的模拟与测试网设置）\n`));
  let closing = false;
  const shutdown = () => {
    if (closing) return; closing = true;
    server.close(async () => { await agentRuntime.close(); await payments.close(); engine.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 60000).unref();
  };
  process.on('SIGINT',shutdown); process.on('SIGTERM',shutdown);
}
