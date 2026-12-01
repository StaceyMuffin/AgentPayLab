import { Router } from 'express';

const DEFAULT_BUDGET = 100000;
const budget = value => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100000000) throw Object.assign(new Error('预算须为 0–100 测试 USDC，最多六位小数。'), {status:400});
  return value;
};
const requiredText = (value, label, max = 8000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw Object.assign(new Error(`${label}须为 1–${max} 个字符。`), {status:400});
  return value.trim();
};

export function createAgentRouter({runtime,payments,adapterStatus}) {
  const router = Router();
  const route = fn => async (req,res,next) => {
    try { await fn(req,res); }
    catch(error) {
      // Expected operational errors carry a safe, user-facing message. Never return SDK errors or credential-bearing request objects.
      const status = error.status || ({VALIDATION:400,NOT_FOUND:404,NOT_CONFIGURED:503,BUSY:409,CONFLICT:409,BUDGET_EXCEEDED:409,REVOKED:409}[error.code]);
      if (status && status < 500) res.status(status).json({error:error.message});
      else if (error.code === 'NOT_CONFIGURED') res.status(503).json({error:'模型或测试支付服务尚未就绪，请检查本机配置并重新启动。'});
      else next(error);
    }
  };
  const session = async id => {
    const found = await runtime.getSession(id);
    if (!found) throw Object.assign(new Error('未找到这个会话。'),{status:404});
    return found;
  };
  router.get('/config', (_req,res) => {
    const adapters = adapterStatus();
    res.json({name:'AgentPay',version:'0.5.0',model:adapters.bailian?.model || 'qwen-plus',configured:Boolean(adapters.bailian?.configured),paymentConfigured:Boolean(adapters.x402?.configured),network:'eip155:84532',defaultBudgetMicros:DEFAULT_BUDGET,
      capabilities:['conversation','get_budget','get_wallet_balances','list_services','create_invoice','list_invoices','get_invoice','pay_invoice','list_payments','get_payment','recover_payment','verify_payment','reconcile_payment',...(payments?.transfer ? ['transfer_usdc']:[])],
      scope:'本机运行 · Base Sepolia 测试资产 · 会话预算内自动付款',ledgerScope:'收支记录仅覆盖本应用管理的付款与收款订单，不是钱包全部链上历史。'});
  });
  router.use((_req,res,next) => runtime && payments ? next() : res.status(503).json({error:'Agent 服务尚未启动，请通过项目启动脚本运行。'}));
  router.get('/sessions',route(async(_req,res) => res.json(await runtime.listSessions())));
  router.post('/sessions',route(async(req,res) => {
    const title = req.body?.title === undefined ? undefined : requiredText(req.body.title,'会话名称',100);
    res.status(201).json(await runtime.createSession({title,budgetMicros:budget(req.body?.budgetMicros ?? DEFAULT_BUDGET)}));
  }));
  router.get('/sessions/:id',route(async(req,res) => res.json(await session(req.params.id))));
  router.post('/sessions/:id/messages',route(async(req,res) => {
    await session(req.params.id);
    const text = requiredText(req.body?.text,'消息');
    const clientRequestId = requiredText(req.body?.clientRequestId,'请求标识',120);
    res.status(202).json(await runtime.sendMessage(req.params.id,{text,clientRequestId}));
  }));
  router.patch('/sessions/:id/budget',route(async(req,res) => {
    await session(req.params.id);
    await runtime.updateBudget(req.params.id,budget(req.body?.budgetMicros));
    res.json(await session(req.params.id));
  }));
  router.post('/sessions/:id/stop',route(async(req,res) => {
    await session(req.params.id);
    await runtime.stopSession(req.params.id);
    res.json(await session(req.params.id));
  }));
  router.get('/wallets',route(async(_req,res) => res.json(await payments.getWallets())));
  router.get('/services',route(async(_req,res) => res.json(await payments.listServices())));
  router.get('/invoices',route(async(_req,res) => res.json(await payments.listInvoices())));
  router.post('/invoices',route(async(req,res) => {
    const title = requiredText(req.body?.title,'收款事项',120);
    const amountMicros = budget(req.body?.amountMicros);
    if (!amountMicros) return res.status(400).json({error:'收款金额必须大于零。'});
    const description = req.body?.description ? requiredText(req.body.description,'说明',1000) : '';
    res.status(201).json(await payments.createInvoice({title,description,amountMicros}));
  }));
  router.get('/invoices/:id',route(async(req,res) => {
    const invoice = await payments.getInvoice(req.params.id);
    if (!invoice) return res.status(404).json({error:'未找到这个收款单。'});
    res.json(invoice);
  }));
  router.get('/payments',route(async(req,res) => res.json(await payments.listPayments(req.query.sessionId ? {sessionId:requiredText(req.query.sessionId,'会话标识',120)} : {}))));
  router.post('/payments/:id/verify',route(async(req,res) => res.json(await payments.verifyPayment(req.params.id))));
  router.post('/payments/:id/reconcile',route(async(req,res) => res.json(await payments.reconcilePayment(req.params.id))));
  router.post('/payments/:id/recover',route(async(req,res) => {
    const sessionId = requiredText(req.body?.sessionId,'会话标识',120);
    await session(sessionId);
    res.json(await payments.recoverPayment({sessionId,paymentId:req.params.id}));
  }));
  return router;
}
