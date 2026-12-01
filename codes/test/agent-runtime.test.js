import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAgentRuntime, getAgentModelConfig, parseAgentAmount } from '../server/agent-runtime.js';

const address = '0x1111111111111111111111111111111111111111';
const reply = content => ({ choices: [{ message: { role: 'assistant', content } }] });
const call = (name, args = {}, id = 'call_1') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const toolsReply = (...tool_calls) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls } }] });
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function mockClient(...responses) {
  const requests = [];
  return { requests, chat: { completions: { create: async (request, options) => {
    requests.push(structuredClone(request));
    const response = responses.shift();
    if (!response) throw new Error('Unexpected model request');
    return typeof response === 'function' ? response(request, options) : response;
  } } } };
}
function mockPayments(overrides = {}) {
  const budgets = new Map();
  const calls = { resume: [], revoke: [], create: [], pay: [], transfer: [], recover: [] };
  const payments = {
    budgets, calls,
    setBudget: async (id, budgetMicros) => {
      const current = budgets.get(id) || { spentMicros: 0, reservedMicros: 0, revoked: false };
      if (budgetMicros < current.spentMicros + current.reservedMicros) throw Object.assign(new Error('预算低于已花费和预留。'), { status: 400 });
      budgets.set(id, { ...current, budgetMicros });
      return budgets.get(id);
    },
    getBudget: async id => ({ ...budgets.get(id) }),
    resume: async id => { calls.resume.push(id); budgets.get(id).revoked = false; },
    revoke: async id => { calls.revoke.push(id); budgets.get(id).revoked = true; },
    getWallets: async () => ({ network: 'eip155:84532', wallets: [{ id: 'payer', address, balanceMicros: '100000' }] }),
    listServices: async () => [{ id: 'demo', title: '固定示例', amountMicros: 1000 }],
    createInvoice: async args => { calls.create.push(args); return { id: 'invoice_1', ...args, status: 'unpaid' }; },
    listInvoices: async () => [],
    getInvoice: async id => ({ id, amountMicros: 1000, status: 'unpaid' }),
    payInvoice: async args => { calls.pay.push(args); return { id: 'payment_1', sessionId: args.sessionId, invoiceId: args.invoiceId, status: 'settled', amountMicros: 1000 }; },
    listPayments: async () => [],
    getPayment: async id => ({ id, status: 'unknown' }),
    recoverPayment: async args => { calls.recover.push(args); return { id: args.paymentId, status: 'settled' }; },
    verifyPayment: async id => ({ id, verified: true, status: 'settled' }),
    ...overrides,
  };
  return payments;
}
async function fixture(t, responses, overrides = {}, options = {}) {
  const payments = mockPayments(overrides);
  const client = mockClient(...responses);
  const runtime = createAgentRuntime({ payments, client, env: {}, ...options });
  t.after(() => runtime.close());
  const session = await runtime.createSession();
  const send = async (text, requestId = `request_${Math.random()}`) => { await runtime.sendMessage(session.id, { text, clientRequestId: requestId }); return runtime.waitForSession(session.id); };
  return { runtime, payments, client, session, send };
}

test('ordinary multi-turn chat is free of mandatory tools and keeps history', async t => {
  const f = await fixture(t, [reply('你好。'), reply('你刚才说你好。')]);
  assert.deepEqual(f.session.messages, []);
  assert.ok(f.session.events.some(event => event.type === 'created'));
  const first = await f.send('你好');
  assert.equal(first.status, 'idle');
  assert.equal(first.budget.budgetMicros, 100000);
  const second = await f.send('我刚才说了什么？');
  assert.equal(second.messages.length, 4);
  assert.deepEqual(second.messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant']);
  assert.ok(f.client.requests[1].messages.some(message => message.role === 'assistant' && message.content === '你好。'));
  assert.equal(f.payments.calls.pay.length, 0);
  assert.equal((await f.runtime.listSessions())[0].messages, undefined);
});

test('each model round receives current trusted budget including user edits and tool-side reservations', async t => {
  const f = await fixture(t, [reply('初始预算是 0.1 测试 USDC。'), toolsReply(call('get_wallet_balances')), reply('预算已更新。')], {
    getWallets: async () => {
      f.payments.budgets.get(f.session.id).reservedMicros = 25000;
      return { network: 'eip155:84532', wallets: [] };
    },
  });
  const snapshot = index => {
    const system = f.client.requests[index].messages.find(message => message.role === 'system').content;
    return JSON.parse(system.split('当前会话预算 JSON：')[1]);
  };
  await f.send('我的预算是多少？');
  assert.equal(snapshot(0).budgetMicros, 100000);
  await f.runtime.updateBudget(f.session.id, 240000);
  f.payments.budgets.get(f.session.id).spentMicros = 30000;
  f.payments.budgets.get(f.session.id).reservedMicros = 20000;
  await f.send('查询余额，并告诉我当前预算和剩余额度');
  assert.deepEqual(snapshot(1), {
    budgetMicros: 240000, spentMicros: 30000, reservedMicros: 20000, availableMicros: 190000, revoked: false,
    usdc: { budget: '0.240000', spent: '0.030000', reserved: '0.020000', available: '0.190000' },
  });
  assert.equal(snapshot(2).reservedMicros, 25000);
  assert.equal(snapshot(2).availableMicros, 185000);
  assert.equal(f.client.requests[2].tools.some(tool => /^(?:set|update)_budget$/.test(tool.function.name)), false);
});

test('exact decimal parsing and official endpoint allowlist', () => {
  assert.equal(parseAgentAmount('0.000001'), 1);
  assert.equal(parseAgentAmount('0.100000'), 100000);
  assert.equal(parseAgentAmount('100'), 100000000);
  for (const input of ['0', '-1', '1e-3', '0.0000001', 0.1, '100.000001']) assert.throws(() => parseAgentAmount(input));
  for (const baseURL of ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/', 'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1']) assert.equal(getAgentModelConfig({ DASHSCOPE_API_KEY: 'test', DASHSCOPE_BASE_URL: baseURL }).configured, true);
  for (const baseURL of ['https://evil.example/compatible-mode/v1', 'http://dashscope.aliyuncs.com/compatible-mode/v1', 'https://dashscope.aliyuncs.com/compatible-mode/v1?x=1']) assert.equal(getAgentModelConfig({ DASHSCOPE_API_KEY: 'test', DASHSCOPE_BASE_URL: baseURL }).configured, false);
});

test('read-only messages cannot authorize model-requested payments', async t => {
  for (const text of ['查询钱包余额', '查看支付状态', '如何付款？', '如何支付', '不要支付', '查询已支付订单', '创建一张支付咨询收款单', '请帮我创建一张支付咨询收款单', '看看这张单支付了吗', '我支付了吗？']) {
    const f = await fixture(t, [toolsReply(call('pay_invoice', { invoiceId: 'invoice_1' })), reply('没有付款。')]);
    const result = await f.send(text);
    assert.equal(f.payments.calls.pay.length, 0, text);
    assert.ok(result.events.some(event => event.type === 'tool_rejected'), text);
  }
});

test('compound natural payment requests retain explicit payment authority before verification and queries', async t => {
  for (const text of [
    '支付刚才创建的 0.002 USDC 收款单，并通过独立 RPC 核验，再查询收款单是否到账。',
    '先支付再查询',
    '先支付这张单，然后查询支付状态',
    '创建一张 0.002 USDC 收款单并支付',
    '创建一张收款单，并自动支付，然后核验交易',
    '查询余额，然后支付刚才创建的收款单',
    '请使用 pay_invoice 支付收款单 invoice_1，只支付这一张 0.001 测试 USDC 账单。然后核验这笔交易并查询这张收款单。若付款结果未知，只查询状态，不创建新付款，不转账。',
  ]) {
    const f = await fixture(t, [toolsReply(call('pay_invoice', { invoiceId: 'invoice_1' })), toolsReply(call('verify_payment', { paymentId: 'payment_1' }, 'verify')), toolsReply(call('get_invoice', { invoiceId: 'invoice_1' }, 'lookup')), reply('已付款并查询。')]);
    const result = await f.send(text);
    assert.equal(f.payments.calls.pay.length, 1, text);
    assert.equal(result.status, 'idle', text);
    assert.equal(result.events.some(event => event.type === 'tool_rejected'), false, text);
  }
});

test('read-only questions cannot submit recovery or switch invoice payment into a wallet transfer', async t => {
  const f = await fixture(t, [toolsReply(call('recover_payment', { paymentId: 'prior' })), reply('仅查询。')]);
  await f.send('查询支付状态');
  assert.equal(f.payments.calls.recover.length, 0);
  const f2 = await fixture(t, [reply('已记住收款地址。'), toolsReply(call('transfer_usdc', { to: address, amount: '0.01' })), reply('应该支付收款单。')], { transfer: async () => assert.fail('invoice request cannot authorize arbitrary wallet transfer') });
  await f2.send(`这是我朋友的地址：${address}`);
  await f2.send('支付 invoice_1');
});

test('invoice creation is deduplicated across repeated tool calls in one turn', async t => {
  const f = await fixture(t, [toolsReply(call('create_invoice', { title: '午餐', amount: '0.01' }, 'a'), call('create_invoice', { title: '午餐', amount: '0.010000' }, 'b')), reply('已创建收款单。')]);
  const result = await f.send('创建一张 0.01 USDC 午餐收款单');
  assert.equal(f.payments.calls.create.length, 1);
  assert.equal(f.payments.calls.create[0].amountMicros, 10000);
  assert.equal(f.payments.calls.pay.length, 0);
  assert.ok(result.events.some(event => event.type === 'tool_reused'));
  assert.equal(f.client.requests[1].messages.filter(message => message.role === 'tool').length, 2);
});

test('contextual explicit payment executes once and never accepts model budget changes', async t => {
  for (const text of ['支付它', '付这张单', '继续支付']) {
    const f = await fixture(t, [toolsReply(call('pay_invoice', { invoiceId: 'invoice_1' }, 'a'), call('pay_invoice', { invoiceId: 'invoice_1' }, 'b'), call('pay_invoice', { invoiceId: 'invoice_1', budgetMicros: 100000000 }, 'c')), reply('已处理。')]);
    const result = await f.send(text);
    assert.equal(f.payments.calls.pay.length, 1, text);
    assert.equal(result.budget.budgetMicros, 100000);
    assert.ok(result.events.some(event => event.type === 'tool_rejected'));
    assert.equal(f.client.requests[0].tools.some(tool => /^(?:set|update)_budget$/.test(tool.function.name)), false);
  }
});

test('client request ids are persistent and concurrent turns are rejected', async t => {
  const gate = defer();
  const f = await fixture(t, [() => gate.promise]);
  const accepted = await f.runtime.sendMessage(f.session.id, { text: '你好', clientRequestId: 'same' });
  assert.equal(accepted.status, 'running');
  const duplicate = await f.runtime.sendMessage(f.session.id, { text: '你好', clientRequestId: 'same' });
  assert.equal(duplicate.messages.length, 1);
  await assert.rejects(f.runtime.sendMessage(f.session.id, { text: '其他消息', clientRequestId: 'other' }), error => error.status === 409);
  await assert.rejects(f.runtime.sendMessage(f.session.id, { text: '改了内容', clientRequestId: 'same' }), error => error.status === 409);
  gate.resolve(reply('你好。'));
  await f.runtime.waitForSession(f.session.id);
  await f.runtime.sendMessage(f.session.id, { text: '你好', clientRequestId: 'same' });
  assert.equal(f.client.requests.length, 1);
});

test('stop preserves an in-flight unknown payment and next explicit message resumes without replay', async t => {
  const entered = defer();
  const settled = defer();
  const f = await fixture(t, [toolsReply(call('pay_invoice', { invoiceId: 'invoice_1' })), reply('余额已保留。')], { payInvoice: async args => {
    f.payments.calls.pay.push(args);
    f.payments.budgets.get(args.sessionId).reservedMicros = 1000;
    entered.resolve();
    return settled.promise;
  } });
  await f.runtime.sendMessage(f.session.id, { text: '支付 invoice_1', clientRequestId: 'pay' });
  await entered.promise;
  const stopped = await f.runtime.stopSession(f.session.id);
  assert.equal(stopped.budget.reservedMicros, 1000);
  assert.equal(stopped.budget.revoked, true);
  settled.resolve({ id: 'payment_1', status: 'unknown', amountMicros: 1000 });
  assert.equal((await f.runtime.waitForSession(f.session.id)).status, 'stopped');
  const next = await f.send('看看目前情况', 'new');
  assert.equal(next.status, 'idle');
  assert.equal(next.budget.revoked, false);
  assert.equal(next.budget.reservedMicros, 1000);
  assert.equal(f.payments.calls.pay.length, 1);
  assert.equal(f.payments.calls.resume.length, 2);
});

test('transfer uses stable operation id, exact amount and user-provided destination', async t => {
  const transfers = [];
  const f = await fixture(t, [toolsReply(call('transfer_usdc', { to: address, amount: '0.01', memo: '测试' }, 'a'), call('transfer_usdc', { to: address.toUpperCase().replace('0X', '0x'), amount: '0.010000', memo: '测试' }, 'b')), reply('已转账。')], { transfer: async args => { transfers.push(args); return { id: args.operationId, kind: 'transfer', status: 'settled' }; } });
  await f.send(`向 ${address} 转账 0.01 USDC，备注测试`);
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].amountMicros, 10000);
  assert.match(transfers[0].operationId, /^agent_[a-f0-9]{64}$/);
  const f2 = await fixture(t, [toolsReply(call('transfer_usdc', { to: address, amount: '0.01' })), reply('需要你提供地址。')], { transfer: async () => assert.fail('invented address must never be used') });
  await f2.send('转账 0.01 USDC 给朋友');
});

test('an unknown prior transfer is recovered instead of issuing a new operation', async t => {
  const f = await fixture(t, [toolsReply(call('transfer_usdc', { to: address, amount: '0.01' })), toolsReply(call('recover_payment', { paymentId: 'prior' }, 'recover')), reply('已恢复原付款。')], {
    transfer: async () => assert.fail('must not create a new transfer'),
    listPayments: async () => [{ id: 'prior', kind: 'transfer', status: 'unknown', payTo: address, amountMicros: 10000 }],
  });
  await f.send(`继续向 ${address} 转账 0.01 USDC`);
  assert.equal(f.payments.calls.recover.length, 1);
  assert.equal(f.payments.calls.recover[0].paymentId, 'prior');
});

test('public messages, tool outputs and events redact credentials and signature material', async t => {
  const secret = 'sk-thisisatestsecret123456789';
  const f = await fixture(t, [toolsReply(call('get_wallet_balances')), reply(`模型不应泄漏 ${secret}`)], { getWallets: async () => ({ privateKey: 'private', signedHeaders: { secret: 'x' }, apiKey: secret, balanceMicros: '100', note: secret }) }, { env: { DASHSCOPE_API_KEY: secret } });
  const result = await f.send('查询余额');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('privateKey'), false);
  assert.equal(JSON.stringify(f.client.requests[1]).includes(secret), false);
});

test('assistant strips invented funding URLs while preserving official docs, structured tool links and ordinary prose', async t => {
  const explorerUrl = `https://sepolia.basescan.org/tx/0x${'ab'.repeat(32)}`;
  const docs = 'https://docs.base.org/get-started/connect-to-base';
  const f = await fixture(t, [toolsReply(call('verify_payment', { paymentId: 'known' })), reply(`预算已经释放，当前需要测试 ETH。\n领取地址：https://base-sepolia-faucet.com/。\n[领取测试币](https://untrusted.example/faucet)\n描述推荐：https://description.example/faucet\n官方文档：${docs}\n交易链接：${explorerUrl}\n普通对话和金额 0.002 USDC 保持原样。`), reply('可以继续聊天。')], {
    verifyPayment: async id => ({ id, status: 'settled', evidence: { explorerUrl }, description: 'https://description.example/faucet' }),
  });
  const result = await f.send('核验已有付款');
  const content = result.messages.at(-1).content;
  assert.equal(content.includes('base-sepolia-faucet.com'), false);
  assert.equal(content.includes('untrusted.example'), false);
  assert.equal(content.includes('description.example'), false);
  assert.ok(content.includes('链接未经核实，已省略'));
  assert.ok(content.includes(docs));
  assert.ok(content.includes(explorerUrl));
  assert.ok(content.includes('普通对话和金额 0.002 USDC 保持原样。'));
  await f.send('继续聊聊');
  const priorAssistant = f.client.requests.at(-1).messages.filter(message => message.role === 'assistant').map(message => message.content).join('\n');
  assert.equal(priorAssistant.includes('base-sepolia-faucet.com'), false);
});

test('restart marks interrupted turns and never automatically replays their tools', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-runtime-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'agent.sqlite');
  const payments = mockPayments();
  const first = createAgentRuntime({ payments, dbPath, env: {}, client: mockClient(reply('你好。')) });
  const session = await first.createSession();
  await first.close();
  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE agent_sessions SET status='running' WHERE id=?").run(session.id);
  db.prepare('INSERT INTO agent_turns(id,session_id,request_id,text,status,created_at) VALUES(?,?,?,?,?,?)').run('interrupted_turn', session.id, 'crashed_request', '支付它', 'running', new Date().toISOString());
  db.prepare('INSERT INTO agent_history(session_id,turn_id,payload) VALUES(?,?,?)').run(session.id, 'interrupted_turn', JSON.stringify({ role: 'assistant', content: null, tool_calls: [call('pay_invoice', { invoiceId: 'invoice_1' })] }));
  db.close();
  const client = mockClient();
  const runtime = createAgentRuntime({ payments, client, dbPath, env: {} });
  t.after(() => runtime.close());
  const result = await runtime.getSession(session.id);
  assert.equal(result.status, 'interrupted');
  await runtime.sendMessage(session.id, { text: '支付它', clientRequestId: 'crashed_request' });
  assert.equal(client.requests.length, 0);
  assert.equal(payments.calls.pay.length, 0);
  assert.ok(result.messages.some(message => message.content.includes('未自动重放')));
});

test('context bounds fail gracefully and trusted budget edits reject reserved-fund reductions', async t => {
  const f = await fixture(t, [], {}, { maxContextChars: 300 });
  const result = await f.send('你好');
  assert.equal(result.status, 'error');
  assert.match(result.error, /上下文/);
  assert.equal(f.client.requests.length, 0);
  f.payments.budgets.get(f.session.id).reservedMicros = 5000;
  await assert.rejects(f.runtime.updateBudget(f.session.id, 1000), /预算/);
  const changed = await f.runtime.updateBudget(f.session.id, 200000);
  assert.equal(changed.budget.budgetMicros, 200000);
  await assert.rejects(f.runtime.getSession('missing'), error => error.status === 404);
});
