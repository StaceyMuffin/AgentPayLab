import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { getUnitSnapshot, summarizeUnits, PRICE_MICROS as DEFAULT_PRICE_MICROS, SUPPORTED_ASSETS, SNAPSHOT_ID } from './data.js';
import { resolveWorkload } from './workloads.js';
import { LIVE_NETWORK, TEST_USDC } from './adapters.js';
import { modelFeeEntry, readModelRates } from './fees.js';
import { isStressScenario, STRESS_SCENARIOS } from './stress.js';
import {
  SIMULATED_ASSET, SIMULATED_NETWORK, ZERO_ADDRESS, agentIdForMode, resourcesForTask,
  verifyMandateEnvelope, verifyRevocationEnvelope,
} from './mandate.js';

const STRATEGIES = ['baseline', 'idempotent', 'controlled'];
const SCENARIOS = ['normal', 'lost_response', 'timeout_after_payment', 'duplicate', 'concurrent', 'revoke_pending', ...STRESS_SCENARIOS.map(item => item.id)];
const now = () => new Date().toISOString();
const parse = (value, fallback = null) => value ? JSON.parse(value) : fallback;
const delay = (ms) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
const money = micros => `${(Number(micros) / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')} USDC`;

/** Stable 32-bit FNV-1a hash in [0, 1). Used for reproducible fault schedules. */
function faultUniform(seed, taskId, unitId) {
  let hash = 2166136261;
  const value = `${seed}:${taskId}:${unitId}`;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x100000000;
}

const fail = (message, code, extra = {}) => Object.assign(new Error(message), {
  code,
  status: code === 'NOT_FOUND' ? 404 : ['TASK_FINISHED', 'TASK_BUSY'].includes(code) ? 409 : 400,
  ...extra,
});

function ensureColumn(db, table, column, ddl) {
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some(item => item.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

export function createEngine({
  dbPath = ':memory:', stepDelayMs = 400, agentRunner, livePurchase, liveProbe, liveFinalityProbe,
  autoReconcileIntervalMs = 15_000,
  env = process.env, allowUnsignedLiveMandates = false,
} = {}) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS mandates (
      id TEXT PRIMARY KEY, principal TEXT NOT NULL, agent TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, input TEXT NOT NULL, status TEXT NOT NULL,
      budget INTEGER NOT NULL CHECK(budget >= 0), spent INTEGER NOT NULL DEFAULT 0,
      reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved >= 0),
      created_at TEXT NOT NULL, revoked_at TEXT, revoke_seq INTEGER,
      result TEXT, error TEXT
    );
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
      logical_id TEXT NOT NULL, asset TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, amount INTEGER NOT NULL,
      reserved INTEGER NOT NULL DEFAULT 0, admitted_seq INTEGER, data TEXT,
      UNIQUE(task_id, logical_id)
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id),
      at TEXT NOT NULL, type TEXT NOT NULL, message TEXT NOT NULL, details TEXT
    );
    CREATE TABLE IF NOT EXISTS merchant_payments (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
      logical_id TEXT NOT NULL, asset TEXT NOT NULL, amount INTEGER NOT NULL,
      settled_at TEXT NOT NULL, settled_seq INTEGER NOT NULL,
      admitted_seq INTEGER NOT NULL, simulated INTEGER NOT NULL, tx_hash TEXT, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS client_receipts (
      payment_id TEXT PRIMARY KEY REFERENCES merchant_payments(id),
      task_id TEXT NOT NULL REFERENCES tasks(id), amount INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS comparisons (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, result TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_fee_entries (
      task_id TEXT NOT NULL REFERENCES tasks(id),
      kind TEXT NOT NULL CHECK(kind IN ('model_call','network_fee')),
      reference TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      detail TEXT NOT NULL,
      PRIMARY KEY(task_id, kind, reference)
    );
    CREATE INDEX IF NOT EXISTS events_task ON events(task_id, id);
    CREATE INDEX IF NOT EXISTS payments_task ON merchant_payments(task_id);
  `);
  // New columns are added defensively so an older database can be reopened.
  ensureColumn(db, 'tasks', 'mandate_id', "TEXT NOT NULL DEFAULT 'local-default'");
  ensureColumn(db, 'tasks', 'workload', "TEXT NOT NULL DEFAULT 'assets'");
  ensureColumn(db, 'tasks', 'price', `INTEGER NOT NULL DEFAULT ${DEFAULT_PRICE_MICROS}`);
  ensureColumn(db, 'tasks', 'units', 'TEXT');
  ensureColumn(db, 'requests', 'unit_id', 'TEXT');
  ensureColumn(db, 'requests', 'resource_path', 'TEXT');
  ensureColumn(db, 'requests', 'probe_used', 'INTEGER');
  ensureColumn(db, 'requests', 'probe_tx', 'TEXT');
  ensureColumn(db, 'requests', 'probe_at', 'TEXT');
  ensureColumn(db, 'requests', 'finality_evidence', 'TEXT');
  ensureColumn(db, 'requests', 'delivery_evidence', 'TEXT');
  ensureColumn(db, 'requests', 'settlement_hint', 'TEXT');
  ensureColumn(db, 'merchant_payments', 'unit_id', 'TEXT');
  ensureColumn(db, 'merchant_payments', 'nonce', 'TEXT');
  ensureColumn(db, 'mandates', 'hierarchy', 'TEXT');
  ensureColumn(db, 'mandates', 'signature', 'TEXT');
  ensureColumn(db, 'mandates', 'mandate_hash', 'TEXT');
  ensureColumn(db, 'mandates', 'verified_at', 'TEXT');
  ensureColumn(db, 'mandates', 'allowed_resources', 'TEXT');
  ensureColumn(db, 'mandates', 'allowed_resources_hash', 'TEXT');
  ensureColumn(db, 'mandates', 'pay_to', 'TEXT');
  ensureColumn(db, 'mandates', 'network', 'TEXT');
  ensureColumn(db, 'mandates', 'asset', 'TEXT');
  ensureColumn(db, 'mandates', 'per_call_cap', 'INTEGER');
  ensureColumn(db, 'mandates', 'task_cap', 'INTEGER');
  ensureColumn(db, 'mandates', 'daily_cap', 'INTEGER');
  ensureColumn(db, 'mandates', 'valid_after', 'INTEGER');
  ensureColumn(db, 'mandates', 'valid_before', 'INTEGER');
  ensureColumn(db, 'mandates', 'nonce', 'TEXT');
  ensureColumn(db, 'mandates', 'revocation_epoch', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'mandates', 'revocation_signature', 'TEXT');
  ensureColumn(db, 'mandates', 'revocation_hash', 'TEXT');
  ensureColumn(db, 'tasks', 'mandate_hash', 'TEXT');
  ensureColumn(db, 'tasks', 'principal', 'TEXT');
  ensureColumn(db, 'tasks', 'agent_id', 'TEXT');
  ensureColumn(db, 'tasks', 'mandate_epoch', 'INTEGER');
  ensureColumn(db, 'requests', 'mandate_hash', 'TEXT');
  ensureColumn(db, 'requests', 'principal', 'TEXT');
  ensureColumn(db, 'requests', 'agent_id', 'TEXT');
  ensureColumn(db, 'requests', 'mandate_epoch', 'INTEGER');
  ensureColumn(db, 'merchant_payments', 'mandate_hash', 'TEXT');
  ensureColumn(db, 'merchant_payments', 'principal', 'TEXT');
  ensureColumn(db, 'merchant_payments', 'agent_id', 'TEXT');
  ensureColumn(db, 'merchant_payments', 'mandate_epoch', 'INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS mandates_principal_nonce ON mandates(principal, nonce) WHERE nonce IS NOT NULL');

  let closed = false;
  const running = new Map();
  const recovering = new Set();
  const inFlight = new Map();
  const checking = new Set();
  const draining = new Set();
  const faulted = new Set();
  const getRow = id => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  const requireRow = id => {
    const task = getRow(id);
    if (!task) throw fail('找不到该任务。', 'NOT_FOUND');
    return task;
  };
  const modelRates = readModelRates(env.MODEL_FEE_RATES_JSON);
  const saveFeeEntry = db.prepare(`
    INSERT INTO task_fee_entries(task_id,kind,reference,recorded_at,detail) VALUES(?,?,?,?,?)
    ON CONFLICT(task_id,kind,reference) DO UPDATE SET recorded_at=excluded.recorded_at, detail=excluded.detail
  `);

  function recordNetworkFees(taskId, evidence) {
    const transactions = new Map();
    for (const proof of evidence) {
      if (proof.verified !== true || !proof.networkFee || !/^0x[\da-f]{64}$/i.test(proof.transactionHash ?? '')) continue;
      const hash = proof.transactionHash.toLowerCase();
      if (!transactions.has(hash)) {
        transactions.set(hash, { ...proof.networkFee, transactionHash: hash, network: LIVE_NETWORK, paymentIds: [] });
      }
      transactions.get(hash).paymentIds.push(proof.paymentId);
    }
    if (!transactions.size) return;
    transaction(() => {
      const priorEntry = db.prepare("SELECT detail FROM task_fee_entries WHERE task_id=? AND kind='network_fee' AND reference=?");
      for (const [hash, detail] of transactions) {
        const prior = parse(priorEntry.get(taskId, hash)?.detail);
        const paymentIds = [...new Set([...(prior?.paymentIds ?? []), ...detail.paymentIds])];
        const fee = prior?.status === 'measured' && detail.status !== 'measured' ? prior : detail;
        saveFeeEntry.run(taskId, 'network_fee', hash, now(), JSON.stringify({ ...fee, paymentIds }));
      }
    });
  }

  function getTaskFees(taskId) {
    const task = requireRow(taskId);
    const simulated = parse(task.input).settlementMode === 'simulated';
    const entries = db.prepare('SELECT kind,detail,recorded_at FROM task_fee_entries WHERE task_id=? ORDER BY kind, reference').all(taskId);
    const modelCalls = [];
    const networkFees = [];
    const measuredPayments = new Set();
    for (const entry of entries) {
      const detail = { ...parse(entry.detail), recordedAt: entry.recorded_at };
      if (entry.kind === 'model_call') modelCalls.push(detail);
      else {
        networkFees.push(detail);
        if (detail.status === 'measured') for (const id of detail.paymentIds) measuredPayments.add(id);
      }
    }
    const unmeasuredNetworkPaymentIds = db.prepare('SELECT id FROM merchant_payments WHERE task_id=? AND simulated=0').all(taskId)
      .filter(({ id }) => !measuredPayments.has(id)).map(({ id }) => id);
    const unresolvedPaymentCount = db.prepare("SELECT count(*) AS count FROM requests WHERE task_id=? AND status='unknown'").get(taskId).count;
    return {
      taskId,
      serviceFees: { currency: 'USDC', simulated, budgetMicros: task.budget, spentMicros: task.spent, reservedMicros: task.reserved },
      modelCalls,
      networkFees,
      unmeasuredNetworkPaymentIds,
      unresolvedPaymentCount,
      tradePrincipal: { status: 'not_applicable' },
    };
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function event(taskId, type, message, details) {
    const result = db.prepare('INSERT INTO events(task_id, at, type, message, details) VALUES (?, ?, ?, ?, ?)')
      .run(taskId, now(), type, message, details ? JSON.stringify(details) : null);
    return Number(result.lastInsertRowid);
  }

  function publicMandate(row) {
    if (!row) return null;
    return {
      id: row.id,
      hierarchy: parse(row.hierarchy),
      effectiveRevoked: mandateChain(row.id).some(item => Boolean(item.revoked_at)),
      budget: hierarchyBudget(row),
      principal: row.principal,
      agentId: row.agent,
      verified: Boolean(row.verified_at && row.mandate_hash),
      mandateHash: row.mandate_hash ?? undefined,
      verifiedAt: row.verified_at ?? undefined,
      allowedResources: parse(row.allowed_resources, []),
      allowedResourcesHash: row.allowed_resources_hash ?? undefined,
      payTo: row.pay_to ?? undefined,
      network: row.network ?? undefined,
      asset: row.asset ?? undefined,
      perCallCapMicros: row.per_call_cap ?? undefined,
      taskCapMicros: row.task_cap ?? undefined,
      dailyCapMicros: row.daily_cap ?? undefined,
      validAfter: row.valid_after ?? undefined,
      validBefore: row.valid_before ?? undefined,
      nonce: row.nonce ?? undefined,
      revocationEpoch: Number(row.revocation_epoch || 0),
      createdAt: row.created_at,
      expiresAt: row.expires_at ?? undefined,
      revokedAt: row.revoked_at ?? undefined,
    };
  }

  function getMandateRow(id) {
    return db.prepare('SELECT * FROM mandates WHERE id = ?').get(id);
  }

  function getMandate(id) {
    const row = getMandateRow(id);
    if (!row) throw fail('找不到该支付授权。', 'NOT_FOUND');
    return publicMandate(row);
  }

  function listMandates() {
    return db.prepare('SELECT * FROM mandates WHERE verified_at IS NOT NULL ORDER BY rowid DESC').all().map(publicMandate);
  }

  function mandateChain(id) {
    const chain = [];
    const seen = new Set();
    let row = getMandateRow(id);
    while (row) {
      if (seen.has(row.id) || chain.length >= 16) throw fail('授权链无效。', 'MANDATE_INVALID');
      seen.add(row.id);
      chain.push(row);
      const parentId = parse(row.hierarchy)?.parentId;
      if (!parentId) break;
      row = getMandateRow(parentId);
      if (!row) throw fail('父授权不存在。', 'MANDATE_INVALID');
    }
    return chain;
  }

  function subtreeIds(id) {
    const ids = new Set([id]);
    const rows = db.prepare('SELECT id,hierarchy FROM mandates WHERE hierarchy IS NOT NULL').all();
    for (let pass = 0; pass < rows.length; pass++) {
      for (const row of rows) if (ids.has(parse(row.hierarchy)?.parentId)) ids.add(row.id);
    }
    return ids;
  }

  function hierarchyBudget(row) {
    if (!row.hierarchy) return null;
    const children = db.prepare('SELECT id,task_cap,hierarchy FROM mandates WHERE hierarchy IS NOT NULL').all()
      .filter(child => parse(child.hierarchy).parentId === row.id);
    const ids = subtreeIds(row.id);
    const tasks = db.prepare('SELECT mandate_id,spent,reserved FROM tasks').all();
    const direct = tasks.filter(task => task.mandate_id === row.id);
    const all = tasks.filter(task => ids.has(task.mandate_id));
    const sum = (rows, field) => rows.reduce((total, item) => total + item[field], 0);
    const allocated = sum(children, 'task_cap');
    const directCommitted = sum(direct, 'spent') + sum(direct, 'reserved');
    return { capMicros:row.task_cap, allocatedMicros:allocated,
      spentMicros:sum(all,'spent'), reservedMicros:sum(all,'reserved'),
      directAvailableMicros:row.task_cap - allocated - directCommitted };
  }

  function checkHierarchyActive(id) {
    const seconds = Math.floor(Date.now() / 1000);
    for (const row of mandateChain(id)) {
      if (row.revoked_at) throw fail('该签名授权已经撤销。', 'MANDATE_REVOKED');
      if (seconds < row.valid_after || seconds >= row.valid_before)
        throw fail(seconds < row.valid_after ? '该签名授权尚未生效。' : '该签名授权已经过期。', seconds < row.valid_after ? 'MANDATE_NOT_ACTIVE' : 'MANDATE_EXPIRED');
    }
  }

  function checkDelegation(mandate, resources) {
    if (mandate.version !== 2 || !mandate.parentId) return;
    const parent = getMandateRow(mandate.parentId);
    const binding = parse(parent?.hierarchy);
    if (!parent?.verified_at || !binding || parent.mandate_hash !== mandate.parentHash
      || binding.delegate.toLowerCase() !== mandate.principal.toLowerCase())
      throw fail('父授权签名或委托人不匹配。', 'MANDATE_PARENT_MISMATCH');
    checkHierarchyActive(parent.id);
    if (mandateChain(parent.id).length >= 16) throw fail('授权层级过深。', 'MANDATE_INVALID');
    const allowed = parse(parent.allowed_resources, []);
    if (resources.some(resource => !allowed.includes(resource))
      || mandate.payTo.toLowerCase() !== parent.pay_to.toLowerCase()
      || mandate.network !== parent.network || mandate.asset.toLowerCase() !== parent.asset.toLowerCase()
      || mandate.validAfter < parent.valid_after || mandate.validBefore > parent.valid_before
      || mandate.perCallCapMicros > parent.per_call_cap || mandate.dailyCapMicros > parent.daily_cap)
      throw fail('子授权扩大了父授权范围。', 'MANDATE_SCOPE_EXCEEDED');
    if (hierarchyBudget(parent).directAvailableMicros < mandate.taskCapMicros)
      throw fail('父授权可分配额度不足。', 'MANDATE_ALLOCATION_EXCEEDED');
  }

  async function registerMandate(envelope) {
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    const verified = await verifyMandateEnvelope(envelope);
    const { mandate, allowedResources, signature, mandateHash } = verified;
    const existing = getMandateRow(mandate.mandateId);
    if (existing?.mandate_hash && existing.mandate_hash.toLowerCase() !== mandateHash.toLowerCase())
      throw fail('该 mandateId 已绑定另一份签名授权。', 'MANDATE_ID_CONFLICT');
    if (existing?.revoked_at) throw fail('该 mandateId 已撤销，不能用新内容覆盖。', 'MANDATE_REVOKED');
    transaction(() => {
    if (!existing?.mandate_hash) checkDelegation(mandate, allowedResources);
    try {
      db.prepare(`INSERT INTO mandates(
        id,principal,agent,created_at,expires_at,revoked_at,signature,mandate_hash,verified_at,
        allowed_resources,allowed_resources_hash,pay_to,network,asset,per_call_cap,task_cap,daily_cap,
        valid_after,valid_before,nonce,revocation_epoch
      ) VALUES(?,?,?,?,?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        principal=excluded.principal, agent=excluded.agent, expires_at=excluded.expires_at,
        signature=excluded.signature, mandate_hash=excluded.mandate_hash, verified_at=excluded.verified_at,
        allowed_resources=excluded.allowed_resources, allowed_resources_hash=excluded.allowed_resources_hash,
        pay_to=excluded.pay_to, network=excluded.network, asset=excluded.asset,
        per_call_cap=excluded.per_call_cap, task_cap=excluded.task_cap, daily_cap=excluded.daily_cap,
        valid_after=excluded.valid_after, valid_before=excluded.valid_before, nonce=excluded.nonce,
        revocation_epoch=excluded.revocation_epoch`)
        .run(mandate.mandateId, mandate.principal, mandate.agentId, now(), new Date(mandate.validBefore * 1000).toISOString(),
          signature, mandateHash, now(), JSON.stringify(allowedResources), mandate.allowedResourcesHash, mandate.payTo,
          mandate.network, mandate.asset, mandate.perCallCapMicros, mandate.taskCapMicros, mandate.dailyCapMicros,
          mandate.validAfter, mandate.validBefore, mandate.nonce, mandate.revocationEpoch);
    } catch (error) {
      if (/UNIQUE constraint failed: mandates\.principal, mandates\.nonce/.test(error.message))
        throw fail('该 principal 与 nonce 已用于另一份授权。', 'MANDATE_NONCE_REUSED');
      throw error;
    }
    if (mandate.version === 2) db.prepare('UPDATE mandates SET hierarchy=? WHERE id=?')
      .run(JSON.stringify({version:2,delegate:mandate.delegate,parentId:mandate.parentId,parentHash:mandate.parentHash}),mandate.mandateId);
    });
    return getMandate(mandate.mandateId);
  }

  async function revokeMandate(id, envelope) {
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    const row = getMandateRow(id);
    if (!row?.verified_at) throw fail('找不到可撤销的签名授权。', 'NOT_FOUND');
    if (row.revoked_at) return publicMandate(row);
    const verified = await verifyRevocationEnvelope(envelope, row);
    db.prepare(`UPDATE mandates SET revoked_at = ?, revocation_epoch = ?, revocation_signature = ?, revocation_hash = ? WHERE id = ?`)
      .run(new Date(verified.message.revokedAt * 1000).toISOString(), verified.message.revocationEpoch,
        verified.signature, verified.revocationHash, id);
    const descendants = subtreeIds(id);
    const affected = db.prepare("SELECT id,mandate_id FROM tasks WHERE status IN ('queued','running','interrupted','waiting_budget')").all().filter(task => descendants.has(task.mandate_id));
    for (const task of affected) event(task.id, 'mandate_revoked', '用户签名授权已撤销；后续新请求将被拒绝。', {
      mandateId: id, revocationEpoch: verified.message.revocationEpoch, revocationHash: verified.revocationHash,
    });
    return getMandate(id);
  }

  // A restart does not imply that an in-flight payment failed. Keep reservations.
  db.prepare(`UPDATE requests SET status='unknown' WHERE status IN ('admitted','paying')
    AND task_id IN (SELECT id FROM tasks WHERE status='waiting_budget')`).run();
  const interrupted = db.prepare("SELECT id FROM tasks WHERE status IN ('queued','running')").all();
  for (const row of interrupted) {
    db.prepare("UPDATE tasks SET status = 'interrupted', error = ? WHERE id = ?")
      .run('服务在任务执行期间重启；保留未知付款的预算预留，请执行对账。', row.id);
    db.prepare("UPDATE requests SET status = 'unknown' WHERE task_id = ? AND status IN ('admitted','paying')").run(row.id);
    event(row.id, 'interrupted', '检测到服务重启；不自动重新签名付款，预算预留保持不变。');
  }

  function validate(input = {}) {
    const workload = input.workload ?? 'assets';
    const strategy = input.strategy ?? 'controlled';
    const scenario = input.scenario ?? 'normal';
    const agentMode = input.agentMode ?? 'scripted';
    const settlementMode = input.settlementMode ?? 'simulated';
    if (!['assets', 'hours'].includes(workload)) throw fail('实验负载无效。', 'VALIDATION');
    let assets = input.assets ?? SUPPORTED_ASSETS;
    if (workload === 'hours') assets = ['BTC'];
    if (!Array.isArray(assets) || !assets.length || assets.length > 3 || assets.some(a => !SUPPORTED_ASSETS.includes(a)))
      throw fail('请选择 BTC、ETH、SOL 中的 1–3 个资产。', 'VALIDATION');
    if (new Set(assets).size !== assets.length) throw fail('资产不能重复。', 'VALIDATION');

    let resolved;
    try {
      resolved = resolveWorkload({ workload, assets, hours: input.hours }, env);
    } catch (error) {
      throw fail(error.message, 'VALIDATION');
    }
    const budgetMicros = input.budgetMicros ?? resolved.defaultBudgetMicros;
    if (!Number.isSafeInteger(budgetMicros) || budgetMicros < 0 || budgetMicros > 1000000)
      throw fail('预算须为 0–1 USDC 之间的整数微单位。', 'VALIDATION');
    const priceMicros = resolved.priceMicros;
    const perTxCapMicros = input.perTxCapMicros ?? priceMicros;
    if (!Number.isSafeInteger(perTxCapMicros) || perTxCapMicros < 0 || perTxCapMicros > 1000000)
      throw fail('单笔上限须为 0–1 USDC 之间的整数微单位。', 'VALIDATION');
    const dailyCapMicros = input.dailyCapMicros ?? 100000000;
    if (!Number.isSafeInteger(dailyCapMicros) || dailyCapMicros < 0 || dailyCapMicros > 1000000000)
      throw fail('日限额须为 0–1000 USDC 之间的整数微单位。', 'VALIDATION');
    const mandateId = input.mandateId ?? 'local-default';
    if (typeof mandateId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(mandateId))
      throw fail('mandate 标识须为小写字母、数字或连字符。', 'VALIDATION');
    const faultRate = input.faultRate ?? null;
    if (faultRate !== null && (!Number.isFinite(faultRate) || faultRate < 0 || faultRate > 1))
      throw fail('故障比例须为 0–1 之间的数。', 'VALIDATION');
    const faultSeed = input.faultSeed ?? 1;
    if (!Number.isSafeInteger(faultSeed) || faultSeed < 0 || faultSeed > 0xffffffff)
      throw fail('故障种子须为 0–4294967295 的整数。', 'VALIDATION');

    if (!STRATEGIES.includes(strategy) || !SCENARIOS.includes(scenario)) throw fail('策略或实验场景无效。', 'VALIDATION');
    if (!['scripted', 'bailian', 'openai'].includes(agentMode) || !['simulated', 'base-sepolia'].includes(settlementMode))
      throw fail('Agent 或结算模式无效。', 'VALIDATION');
    if (agentMode !== 'scripted' && !agentRunner) throw fail('尚未配置真实模型；请先配置服务端模型密钥。', 'NOT_CONFIGURED');
    if (agentMode !== 'scripted' && workload !== 'assets')
      throw fail('真实 LLM 目前只支持 3 资产负载；小时 K 线请使用确定性脚本。', 'VALIDATION');
    if (settlementMode === 'base-sepolia' && !livePurchase) throw fail('尚未配置 Base Sepolia 支付适配器。', 'NOT_CONFIGURED');
    if (settlementMode !== 'simulated' && isStressScenario(scenario)) throw fail('新增压力场景仅支持本地模拟结算。', 'VALIDATION');
    if (settlementMode === 'base-sepolia' && strategy !== 'controlled')
      throw fail('真实测试网仅允许完整控制器；放宽预算与撤销限制的对照策略请使用模拟结算。', 'VALIDATION');
    if (agentMode !== 'scripted' && scenario !== 'normal')
      throw fail('可复现实验使用脚本规划器；真实 LLM 目前支持正常场景。', 'VALIDATION');
    const prompt = input.prompt ?? '获取 BTC、ETH、SOL 的市场数据，并比较它们的 24 小时变化。';
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) throw fail('任务描述须为 1–4000 个字符。', 'VALIDATION');
    return {
      prompt: prompt.trim(), assets, units: resolved.units.map(unit => unit.id), workload, hours: resolved.hours,
      snapshotId: resolved.snapshotId, priceMicros, budgetMicros, perTxCapMicros, dailyCapMicros, mandateId,
      strategy, scenario, agentMode, settlementMode, faultRate, faultSeed,
    };
  }

  function resolveMandateForTask(input) {
    let row = getMandateRow(input.mandateId);
    if (!row) {
      if (input.settlementMode === 'base-sepolia' && !allowUnsignedLiveMandates)
        throw fail('Base Sepolia 任务必须先导入用户签署的 EIP-712 mandate。', 'SIGNED_MANDATE_REQUIRED');
      db.prepare('INSERT INTO mandates(id,principal,agent,created_at,expires_at,revoked_at) VALUES(?,?,?,?,NULL,NULL)')
        .run(input.mandateId, 'local-user', 'local-agent', now());
      row = getMandateRow(input.mandateId);
    }
    if (!row.verified_at || !row.mandate_hash) {
      if (input.settlementMode === 'base-sepolia' && !allowUnsignedLiveMandates)
        throw fail('Base Sepolia 任务不能使用未签名的本地实验授权。', 'SIGNED_MANDATE_REQUIRED');
      return { row, input, signed: false };
    }

    if (input.strategy !== 'controlled')
      throw fail('用户签名授权只能由完整任务控制器执行；弱策略仅用于未签名模拟对照。', 'MANDATE_STRATEGY_MISMATCH');

    checkHierarchyActive(row.id);
    const current = Math.floor(Date.now() / 1000);
    if (row.revoked_at) throw fail('该签名授权已经撤销。', 'MANDATE_REVOKED');
    if (current < row.valid_after) throw fail('该签名授权尚未生效。', 'MANDATE_NOT_ACTIVE');
    if (current >= row.valid_before) throw fail('该签名授权已经过期。', 'MANDATE_EXPIRED');
    const expectedAgent = agentIdForMode(input.agentMode);
    if (row.agent !== expectedAgent) throw fail(`签名授权仅允许 ${row.agent}，当前任务为 ${expectedAgent}。`, 'MANDATE_AGENT_MISMATCH');
    const expectedNetwork = input.settlementMode === 'base-sepolia' ? LIVE_NETWORK : SIMULATED_NETWORK;
    const expectedAsset = input.settlementMode === 'base-sepolia' ? TEST_USDC : SIMULATED_ASSET;
    const expectedPayTo = input.settlementMode === 'base-sepolia' ? env.X402_PAY_TO : ZERO_ADDRESS;
    if (row.network !== expectedNetwork) throw fail('签名授权的网络与任务结算模式不匹配。', 'MANDATE_NETWORK_MISMATCH');
    if (String(row.asset).toLowerCase() !== expectedAsset.toLowerCase()) throw fail('签名授权的支付资产与任务不匹配。', 'MANDATE_ASSET_MISMATCH');
    if (String(row.pay_to).toLowerCase() !== String(expectedPayTo || '').toLowerCase()) throw fail('签名授权的收款地址与任务不匹配。', 'MANDATE_PAYEE_MISMATCH');
    const allowed = new Set(parse(row.allowed_resources, []));
    const requested = resourcesForTask(input);
    if (requested.some(resource => !allowed.has(resource))) throw fail('任务包含签名授权范围之外的数据资源。', 'MANDATE_RESOURCE_MISMATCH');
    if (input.perTxCapMicros > row.per_call_cap) throw fail('任务单笔上限超过签名授权上限。', 'MANDATE_CAP_EXCEEDED');
    if (input.budgetMicros > row.task_cap) throw fail('任务预算超过签名授权的任务上限。', 'MANDATE_CAP_EXCEEDED');
    return {
      row,
      signed: true,
      input: {
        ...input,
        dailyCapMicros: Math.min(input.dailyCapMicros, row.daily_cap),
        mandateHash: row.mandate_hash,
        principal: row.principal,
        agentId: row.agent,
        mandateEpoch: Number(row.revocation_epoch || 0),
      },
    };
  }

  function signedMandateAdmission(taskId, input, unit, price) {
    if (!input.mandateHash) return true;
    try { checkHierarchyActive(input.mandateId); }
    catch (error) {
      event(taskId, 'blocked_mandate', error.message, {code:error.code});
      return false;
    }
    const mandate = getMandateRow(input.mandateId);
    const current = Math.floor(Date.now() / 1000);
    let reason;
    let code;
    if (!mandate?.verified_at || String(mandate.mandate_hash).toLowerCase() !== input.mandateHash.toLowerCase()) {
      reason = '签名授权记录不存在或已改变'; code = 'MANDATE_INVALID';
    } else if (mandate.revoked_at || Number(mandate.revocation_epoch || 0) !== input.mandateEpoch) {
      reason = '用户签名授权已经撤销'; code = 'MANDATE_REVOKED';
    } else if (current < mandate.valid_after || current >= mandate.valid_before) {
      reason = current < mandate.valid_after ? '签名授权尚未生效' : '签名授权已经过期';
      code = current < mandate.valid_after ? 'MANDATE_NOT_ACTIVE' : 'MANDATE_EXPIRED';
    } else if (price > mandate.per_call_cap) {
      reason = '请求金额超过签名的单次上限'; code = 'MANDATE_CAP_EXCEEDED';
    } else if (!parse(mandate.allowed_resources, []).includes(unit.hour === null ? `market-data/${unit.asset}` : `market-data/hour/${unit.hour}`)) {
      reason = '请求资源不在签名授权范围内'; code = 'MANDATE_RESOURCE_MISMATCH';
    }
    if (!reason) return true;
    event(taskId, 'blocked_mandate', `${unit.id} 被拒绝：${reason}。`, { unit: unit.id, mandateId: input.mandateId, mandateHash: input.mandateHash, code });
    return false;
  }

  function unitFrom(input, value) {
    const id = typeof value === 'object' && value ? (value.unit ?? value.id ?? value.asset ?? value.symbol) : value;
    if (typeof id !== 'string' || !input.units.includes(id)) throw fail('Agent 请求了任务授权范围之外的数据。', 'ASSET_NOT_ALLOWED');
    if (input.workload === 'hours') {
      const hour = Number(id.split(':')[1]);
      return { id, asset: 'BTC', hour };
    }
    return { id, asset: id, hour: null };
  }

  function releaseReservation(taskId, requestId, reason = 'unpaid') {
    const request = db.prepare('SELECT reserved,logical_id FROM requests WHERE id = ?').get(requestId);
    if (!request?.reserved) return 0;
    db.prepare('UPDATE tasks SET reserved = reserved - ? WHERE id = ?').run(request.reserved, taskId);
    db.prepare('UPDATE requests SET reserved = 0 WHERE id = ?').run(requestId);
    event(taskId, 'reservation_closed', reason === 'settled' ? '原预留转为已支出。' : '原预留已释放。', {
      logicalId:request.logical_id, amountMicros:request.reserved, reason,
    });
    return request.reserved;
  }

  function creditPayment(taskId, requestId, payment) {
    const receipt = db.prepare('INSERT OR IGNORE INTO client_receipts(payment_id,task_id,amount) VALUES(?,?,?)')
      .run(payment.id, taskId, payment.amount);
    if (receipt.changes) db.prepare('UPDATE tasks SET spent = spent + ? WHERE id = ?').run(payment.amount, taskId);
    releaseReservation(taskId, requestId, 'settled');
  }

  function acknowledgePayment(taskId, requestId, payment, deliveryEvidence) {
    transaction(() => {
      creditPayment(taskId, requestId, payment);
      db.prepare("UPDATE requests SET status = 'completed', data = ?, delivery_evidence = COALESCE(?, delivery_evidence) WHERE id = ?")
        .run(payment.data, deliveryEvidence ? JSON.stringify(deliveryEvidence) : null, requestId);
    });
    event(taskId, 'delivered', `${payment.asset} 数据已返回，客户端确认这笔付款。`, { paymentId: payment.id, amountMicros: payment.amount });
    return parse(payment.data);
  }

  function markDeliveryDispute(taskId, request, error) {
    if (!error.deliveryEvidence) return;
    db.prepare('UPDATE requests SET delivery_evidence=?, settlement_hint=COALESCE(?,settlement_hint) WHERE id=?')
      .run(JSON.stringify(error.deliveryEvidence), error.transactionHash ?? null, request.id);
    event(taskId, 'delivery_dispute_opened', `${request.asset} 交付证据不齐，暂不确认交付。`, {
      logicalId: request.logical_id, reason: error.deliveryEvidence.reason,
    });
  }

  function makeRequest(taskId, unit, input) {
    const logicalId = `${taskId}:${unit.id}:${input.snapshotId}`;
    db.prepare(`INSERT OR IGNORE INTO requests(
      id,task_id,logical_id,asset,unit_id,resource_path,status,amount,mandate_hash,principal,agent_id,mandate_epoch
    ) VALUES(?,?,?,?,?,?, 'created', ?,?,?,?,?)`)
      .run(randomUUID(), taskId, logicalId, unit.asset, unit.id,
        unit.hour === null ? `market-data/${unit.asset}` : `market-data/hour/${unit.hour}`, input.priceMicros,
        input.mandateHash ?? null, input.principal ?? null, input.agentId ?? null, input.mandateEpoch ?? null);
    db.prepare('UPDATE requests SET attempts = attempts + 1 WHERE task_id = ? AND logical_id = ?').run(taskId, logicalId);
    return db.prepare('SELECT * FROM requests WHERE task_id = ? AND logical_id = ?').get(taskId, logicalId);
  }

  function liveEvents(taskId) {
    return value => {
      if (!closed && value && typeof value === 'object')
        event(taskId, value.type ?? 'x402', value.message ?? 'x402 支付流程事件。', value.details);
    };
  }

  function recordLivePayment(taskId, request, result) {
    const amountMicros = result.amountMicros ?? request.amount;
    if (amountMicros !== request.amount)
      throw fail('服务报价与本地预算预留不一致；停止后续付款并核对交易。', 'PAYMENT_OUTCOME_UNKNOWN', { preserveReservation: true });
    return transaction(() => {
      const existing = db.prepare('SELECT * FROM merchant_payments WHERE id = ?').get(request.logical_id);
      if (existing) {
        if (result.transactionHash && existing.tx_hash && result.transactionHash.toLowerCase() !== existing.tx_hash.toLowerCase())
          throw fail('返回结果与已核验交易不匹配。', 'PAYMENT_OUTCOME_UNKNOWN', { preserveReservation: true });
        if (result.data && !parse(existing.data)) {
          db.prepare('UPDATE merchant_payments SET data=? WHERE id=?').run(JSON.stringify(result.data), existing.id);
          return { ...existing, data: JSON.stringify(result.data) };
        }
        return existing;
      }
      const message = result.chainVerified ? '已通过最终确认区块对账。' : '已取得 x402 结算回执。';
      const settledSeq = event(taskId, 'settled', `${request.asset} ${message}`, {
        paymentId: request.logical_id, authorizationId: result.paymentId, amountMicros,
        transactionHash: result.transactionHash ?? null, simulated: false, nonce: result.nonce ?? null,
        evidenceSource: 'local_known_receipt', chainVerified: result.chainVerified === true,
      });
      db.prepare(`INSERT INTO merchant_payments(
        id,task_id,logical_id,asset,unit_id,amount,settled_at,settled_seq,admitted_seq,simulated,tx_hash,nonce,data,
        mandate_hash,principal,agent_id,mandate_epoch
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(request.logical_id, taskId, request.logical_id, request.asset, request.unit_id,
          amountMicros, now(), settledSeq, request.admitted_seq, 0, result.transactionHash ?? null, result.nonce ?? null, JSON.stringify(result.data ?? null),
          request.mandate_hash ?? null, request.principal ?? null, request.agent_id ?? null, request.mandate_epoch ?? null);
      return db.prepare('SELECT * FROM merchant_payments WHERE id = ?').get(request.logical_id);
    });
  }

  async function probeAuthorization(taskId, request) {
    if (!liveProbe) return null;
    try {
      const evidence = await liveProbe({
        taskId, logicalId: request.logical_id, paymentId: request.logical_id,
        asset: request.asset, unit: request.unit_id ?? request.asset,
      });
      if (closed) return null;
      db.prepare('UPDATE requests SET probe_used = ?, probe_tx = ?, probe_at = ? WHERE id = ?')
        .run(evidence.used ? 1 : 0, evidence.transactionHash ?? null, evidence.checkedAt ?? now(), request.id);
      event(taskId, 'authorization_state_checked', evidence.used
        ? `${request.asset} 的支付授权已在链上使用。`
        : `${request.asset} 的支付授权尚未在链上使用；可能仍在结算，不能据此释放预留。`, {
        logicalId: request.logical_id, used: Boolean(evidence.used), transactionHash: evidence.transactionHash ?? null,
      });
      return evidence;
    } catch (error) {
      event(taskId, 'authorization_probe_failed', `${request.asset} 的链上授权状态探测失败；保留原状态。`, { logicalId: request.logical_id, code: error.code ?? 'PROBE_ERROR' });
      return null;
    }
  }

  async function recoverLiveRequest(taskId, requestId, { manual = false } = {}) {
    const request = db.prepare('SELECT * FROM requests WHERE id = ? AND task_id = ?').get(requestId, taskId);
    if (!request) throw fail('找不到需要恢复的请求。', 'NOT_FOUND');
    if (inFlight.has(request.logical_id)) return inFlight.get(request.logical_id);
    if (request.status === 'completed') return parse(request.data);
    if (request.status !== 'unknown' || !request.admitted_seq)
      throw fail('只允许恢复已有准入记录且付款结果未知的请求。', 'RECOVERY_NOT_ALLOWED');
    const automaticAlreadyAttempted = db.prepare("SELECT details FROM events WHERE task_id = ? AND type = 'recovery_started'").all(taskId)
      .some(row => { const details = parse(row.details, {}); return details.logicalId === request.logical_id && details.mode === 'auto'; });
    if (!manual && automaticAlreadyAttempted)
      throw fail('该请求已完成一次自动恢复；结果仍未知，请使用手动恢复核对原授权。', 'PAYMENT_OUTCOME_UNKNOWN', { preserveReservation: true });
    if (!livePurchase) throw fail('尚未配置 Base Sepolia 支付适配器。', 'NOT_CONFIGURED');
    const attempt = async () => {
      const evidence = await probeAuthorization(taskId, request);
      event(taskId, 'recovery_started', `${request.asset} 使用原支付授权恢复；不新增准入、签名或预算预留。`, {
        mode: manual ? 'manual' : 'auto', logicalId: request.logical_id, paymentId: request.logical_id,
        admittedSequence: request.admitted_seq, reservationMicros: request.reserved,
        authorizationUsed: evidence ? Boolean(evidence.used) : null,
      });
      db.prepare('UPDATE requests SET attempts = attempts + 1 WHERE id = ?').run(request.id);
      try {
        const result = await livePurchase({ taskId, logicalId: request.logical_id, paymentId: request.logical_id,
          asset: request.asset, unit: request.unit_id ?? request.asset, resourcePath: request.resource_path,
          amountMicros: request.amount, snapshotId: parse(requireRow(taskId).input).snapshotId, recoveryOnly: true, onEvent: liveEvents(taskId) });
        if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
        const payment = recordLivePayment(taskId, request, result);
        const data = acknowledgePayment(taskId, request.id, payment, result.deliveryEvidence);
        event(taskId, 'recovery_success', `${request.asset} 已恢复原请求结果。`, { logicalId: request.logical_id, mode: manual ? 'manual' : 'auto' });
        return data;
      } catch (error) {
        if (closed) throw error;
        markDeliveryDispute(taskId, request, error);
        // Recovery cannot prove the old authorization was never submitted. Even
        // missing configuration/storage must preserve the original reservation.
        db.prepare("UPDATE requests SET status = 'unknown' WHERE id = ?").run(request.id);
        event(taskId, 'recovery_failed', `${request.asset} 恢复未完成；保留原授权和预算预留。`, {
          logicalId: request.logical_id, mode: manual ? 'manual' : 'auto', code: error.code ?? 'ADAPTER_ERROR',
        });
        throw fail(error.message || '原付款结果仍未知。', 'PAYMENT_OUTCOME_UNKNOWN', { preserveReservation: true });
      }
    };
    const promise = attempt();
    inFlight.set(request.logical_id, promise);
    try { return await promise; }
    finally { if (inFlight.get(request.logical_id) === promise) inFlight.delete(request.logical_id); }
  }

  function shouldInjectFault(input, unit) {
    if (!['lost_response', 'timeout_after_payment', 'stress_network_drop', 'stress_partial_response', 'stress_invalid_receipt'].includes(input.scenario)) return false;
    if (input.faultRate !== null && input.faultRate !== undefined) {
      // Seed by unit only, so every strategy arm in one comparison sees the same faults.
      return faultUniform(input.faultSeed, unit.id) < input.faultRate;
    }
    if (input.workload === 'hours') return unit.hour !== null && unit.hour % 5 === 4;
    return unit.id === input.units[0];
  }

  function dailyCommitted(mandateId, dayStart) {
    const ids = subtreeIds(mandateId);
    const rows = db.prepare('SELECT mandate_id, spent, reserved, created_at FROM tasks').all().filter(row => ids.has(row.mandate_id));
    return rows.reduce((sum, row) => row.created_at >= dayStart ? sum + row.spent + row.reserved : sum, 0);
  }

  async function performPurchase(taskId, unit, request) {
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    const row = requireRow(taskId);
    const input = parse(row.input);
    const deduplicate = input.strategy !== 'baseline';
    const paymentId = deduplicate ? request.logical_id : randomUUID();
    const price = request.amount;
    if (request.status === 'expired_unpaid' || request.status === 'disputed')
      throw fail('原请求已过期或存在交付争议，已停止签发新付款。', 'POLICY_BLOCKED');
    const cached = deduplicate ? db.prepare('SELECT * FROM merchant_payments WHERE id = ?').get(paymentId) : null;
    if (cached && parse(cached.data)) {
      event(taskId, 'cache_hit', `${unit.id} 使用原逻辑请求取回已付款结果，没有新付款。`, { paymentId });
      await delay(stepDelayMs / 3);
      if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
      return acknowledgePayment(taskId, request.id, cached);
    }
    if (request.status === 'unknown' && input.settlementMode !== 'simulated')
      throw fail('该付款结果未知；已停止重新签名，请先核对链上交易。', 'PAYMENT_OUTCOME_UNKNOWN', { preserveReservation: true });

    let admittedSeq;
    transaction(() => {
      const current = requireRow(taskId);
      const hardControlled = input.strategy === 'controlled' || Boolean(input.mandateHash);
      if (!signedMandateAdmission(taskId, input, unit, price)) {
        db.prepare("UPDATE requests SET status = 'blocked' WHERE id = ?").run(request.id);
        return;
      }
      if (hardControlled && current.revoked_at) {
        db.prepare("UPDATE requests SET status = 'blocked' WHERE id = ?").run(request.id);
        event(taskId, 'blocked_revoked', `${unit.id} 被拒绝：任务授权已撤销。`, { unit: unit.id });
        return;
      }
      if (input.mandateHash) {
        const chain = mandateChain(input.mandateId);
        const own = hierarchyBudget(chain[0]);
        const day = now().slice(0,10) + 'T00:00:00.000Z';
        if ((own && own.directAvailableMicros < price)
          || chain.some(parent => dailyCommitted(parent.id, day) + price > parent.daily_cap)) {
          const tasks = db.prepare('SELECT mandate_id,spent,reserved,created_at FROM tasks').all();
          const directSpent = tasks.filter(task => task.mandate_id === input.mandateId).reduce((sum,task) => sum + task.spent,0);
          const canWait = (!own || own.capMicros - own.allocatedMicros - directSpent >= price)
            && chain.every(parent => {
              const ids = subtreeIds(parent.id);
              const spent = tasks.filter(task => ids.has(task.mandate_id) && task.created_at >= day)
                .reduce((sum,task) => sum + task.spent,0);
              return spent + price <= parent.daily_cap;
            });
          db.prepare('UPDATE requests SET status=? WHERE id=?').run(canWait ? 'waiting_budget' : 'blocked',request.id);
          event(taskId, canWait ? 'waiting_budget' : 'blocked_hierarchy_budget',
            canWait ? '等待授权链释放在途额度。' : '授权链累计额度不足。', {mandateId:input.mandateId});
          return;
        }
      }
      // The baseline keeps a per-payment limit; only controlled has an aggregate cap.
      const dayStart = now().slice(0, 10) + 'T00:00:00.000Z';
      if (hardControlled && current.created_at < dayStart && request.status === 'waiting_budget') {
        db.prepare("UPDATE requests SET status='blocked' WHERE id=?").run(request.id);
        event(taskId, 'blocked_daily_cap', `${unit.id} 的等待队列已跨 UTC 计费日，需要新建任务。`);
        return;
      }
      const available = hardControlled ? current.budget - current.spent - current.reserved : current.budget;
      if (available < price) {
        const canWait = hardControlled && current.budget - current.spent >= price && current.reserved > 0;
        db.prepare('UPDATE requests SET status = ? WHERE id = ?').run(canWait ? 'waiting_budget' : 'blocked', request.id);
        if (request.status !== 'waiting_budget' || !canWait) event(taskId, canWait ? 'waiting_budget' : 'blocked_budget',
          canWait ? `${unit.id} 等待其他请求释放预算。` : `${unit.id} 被拒绝：可用任务预算不足。`,
          { unit: unit.id, logicalId: request.logical_id, availableMicros: available, amountMicros: price });
        return;
      }
      if (hardControlled && price > input.perTxCapMicros) {
        db.prepare("UPDATE requests SET status = 'blocked' WHERE id = ?").run(request.id);
        event(taskId, 'blocked_per_tx_cap', `${unit.id} 被拒绝：超过单笔上限。`, { unit: unit.id, amountMicros: price, perTxCapMicros: input.perTxCapMicros });
        return;
      }
      if (hardControlled) {
        const committed = dailyCommitted(input.mandateId, dayStart);
        if (committed + price > input.dailyCapMicros) {
          db.prepare("UPDATE requests SET status = 'blocked' WHERE id = ?").run(request.id);
          event(taskId, 'blocked_daily_cap', `${unit.id} 被拒绝：超过 mandate 当日限额。`, {
            unit: unit.id, committedMicros: committed, amountMicros: price, dailyCapMicros: input.dailyCapMicros, mandateId: input.mandateId,
          });
          return;
        }
      }
      admittedSeq = event(taskId, 'admitted', `${unit.id} 请求获准${hardControlled ? `，原子预留 ${money(price)}` : '（仅执行单笔限额检查）'}。`, {
        unit: unit.id, logicalId: request.logical_id, paymentId,
        mandateId: input.mandateId, mandateHash: input.mandateHash ?? null,
      });
      db.prepare("UPDATE requests SET status = 'admitted', admitted_seq = ? WHERE id = ?").run(admittedSeq, request.id);
      if (hardControlled) {
        db.prepare('UPDATE tasks SET reserved = reserved + ? WHERE id = ?').run(price, taskId);
        db.prepare('UPDATE requests SET reserved = ? WHERE id = ?').run(price, request.id);
      }
    });
    if (!admittedSeq) {
      if (db.prepare('SELECT status FROM requests WHERE id=?').get(request.id)?.status === 'waiting_budget')
        throw fail('请求正在等待可用预算。', 'WAITING_BUDGET');
      throw fail('请求被任务预算或撤销策略阻止。', 'POLICY_BLOCKED');
    }
    event(taskId, input.settlementMode === 'simulated' ? 'payment_required_simulated' : 'payment_required',
      input.settlementMode === 'simulated' ? `${unit.id} 模拟付费服务要求支付 ${money(price)}。` : `${unit.id} 开始调用真实 x402 付费 API。`, { simulated: input.settlementMode === 'simulated' });
    await delay(stepDelayMs);
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    db.prepare("UPDATE requests SET status = 'paying' WHERE id = ?").run(request.id);

    try {
      let data;
      let transactionHash = null;
      let nonce = null;
      if (input.settlementMode === 'base-sepolia') {
        const fault = shouldInjectFault(input, unit) && !faulted.has(`${taskId}:${unit.id}`) ? input.scenario : undefined;
        if (fault) faulted.add(`${taskId}:${unit.id}`);
        const result = await livePurchase({ taskId, logicalId: request.logical_id, paymentId, asset: unit.asset, unit: unit.id,
          resourcePath: request.resource_path, amountMicros: price, snapshotId: input.snapshotId, recoveryOnly: false, fault, onEvent: liveEvents(taskId) });
        if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
        nonce = result.nonce ?? null;
        const payment = recordLivePayment(taskId, { ...request, admitted_seq: admittedSeq }, result);
        return acknowledgePayment(taskId, request.id, payment, result.deliveryEvidence);
      } else {
        data = getUnitSnapshot(unit, { env });
      }
      if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
      let payment;
      transaction(() => {
        const settledSeq = event(taskId, 'settled', `${unit.id} ${input.settlementMode === 'simulated' ? '模拟商户账本记账成功' : '测试网付款成功'}。`, { paymentId, amountMicros: price, transactionHash, simulated: input.settlementMode === 'simulated', nonce });
        db.prepare(`INSERT OR IGNORE INTO merchant_payments(
          id,task_id,logical_id,asset,unit_id,amount,settled_at,settled_seq,admitted_seq,simulated,tx_hash,nonce,data,
          mandate_hash,principal,agent_id,mandate_epoch
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(paymentId, taskId, request.logical_id, unit.asset, unit.id, price, now(), settledSeq, admittedSeq,
            input.settlementMode === 'simulated' ? 1 : 0, transactionHash, nonce, JSON.stringify(data),
            input.mandateHash ?? null, input.principal ?? null, input.agentId ?? null, input.mandateEpoch ?? null);
        payment = db.prepare('SELECT * FROM merchant_payments WHERE id = ?').get(paymentId);
      });
      // Fault boundary is after durable merchant settlement, before buyer acknowledgement.
      if (shouldInjectFault(input, unit) && !faulted.has(`${taskId}:${unit.id}`)) {
        faulted.add(`${taskId}:${unit.id}`);
        if (['stress_partial_response', 'stress_invalid_receipt'].includes(input.scenario)) {
          const dataValid = input.scenario !== 'stress_partial_response';
          transaction(() => {
            creditPayment(taskId, request.id, payment);
            db.prepare("UPDATE requests SET status='disputed' WHERE id=?").run(request.id);
            markDeliveryDispute(taskId, request, { deliveryEvidence: { simulated:true, verified:false, dataValid,
              receiptValid:!dataValid, bindingValid:false, reason:dataValid ? 'invalid_or_missing_receipt' : 'invalid_data' } });
          });
          throw fail('模拟付款已记账，交付证据校验未通过。', 'SIMULATED_DELIVERY_DISPUTE');
        }
        if (input.scenario === 'timeout_after_payment') await delay(stepDelayMs * 2);
        if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
        db.prepare("UPDATE requests SET status = 'unknown' WHERE id = ?").run(request.id);
        event(taskId, input.scenario === 'timeout_after_payment' ? 'payment_timeout' : 'response_lost',
          input.scenario === 'timeout_after_payment' ? `${unit.id} 商户已记账，但响应延迟触发客户端模拟超时；客户端付款结果未知。` : `${unit.id} 商户已记账，但响应被故障注入器丢弃；客户端付款结果未知。`,
          { paymentId, reservationPreserved: input.strategy === 'controlled' });
        throw fail('模拟响应丢失。', 'SIMULATED_RESPONSE_LOST', { preserveReservation: true });
      }
      return acknowledgePayment(taskId, request.id, payment);
    } catch (error) {
      if (closed) throw error;
      if (['SIMULATED_RESPONSE_LOST', 'SIMULATED_DELIVERY_DISPUTE'].includes(error.code)) throw error;
      const uncertain = error.preserveReservation || error.code === 'PAYMENT_OUTCOME_UNKNOWN';
      // Adapter errors are treated as unknown unless explicitly proven not submitted.
      const knownFailure = error.code === 'PAYMENT_NOT_SUBMITTED' || error.code === 'NOT_CONFIGURED';
      const preserve = uncertain || (input.settlementMode === 'base-sepolia' && !knownFailure);
      transaction(() => {
        db.prepare('UPDATE requests SET status = ? WHERE id = ?').run(preserve ? 'unknown' : 'failed', request.id);
        if (!preserve) releaseReservation(taskId, request.id);
        markDeliveryDispute(taskId, request, error);
        event(taskId, preserve ? 'payment_unknown' : 'payment_failed', preserve ? `${unit.id} 付款结果未知，保留预留，不重新签名。` : `${unit.id} 付款未成功：${error.message}`, { code: error.code ?? 'ADAPTER_ERROR' });
      });
      throw error;
    }
  }

  async function buyOnce(taskId, unit) {
    const input = parse(requireRow(taskId).input);
    if (!input.units.includes(unit.id)) throw fail('Agent 请求了任务授权范围之外的数据。', 'ASSET_NOT_ALLOWED');
    const request = makeRequest(taskId, unit, input);
    if (input.strategy !== 'baseline' && inFlight.has(request.logical_id)) {
      event(taskId, 'deduplicated', `${unit.id} 的同一逻辑请求正在执行，共享已有请求。`, { logicalId: request.logical_id });
      return inFlight.get(request.logical_id);
    }
    const promise = performPurchase(taskId, unit, request);
    if (input.strategy !== 'baseline') inFlight.set(request.logical_id, promise);
    try { return await promise; }
    finally { if (inFlight.get(request.logical_id) === promise) inFlight.delete(request.logical_id); }
  }

  async function getMarketData(taskId, value) {
    const input = parse(requireRow(taskId).input);
    const unit = unitFrom(input, value);
    event(taskId, 'tool_call', `Agent 调用 get_market_data(${unit.id})。`, { tool: 'get_market_data', unit: unit.id, asset: unit.asset });
    try { return await buyOnce(taskId, unit); }
    catch (error) {
      if (error.code === 'PAYMENT_OUTCOME_UNKNOWN' && input.settlementMode === 'base-sepolia' && (!error.deliveryEvidence || error.retryOriginal)) {
        const request = db.prepare('SELECT id FROM requests WHERE task_id = ? AND unit_id = ?').get(taskId, unit.id);
        return recoverLiveRequest(taskId, request.id);
      }
      if (error.code !== 'SIMULATED_RESPONSE_LOST') throw error;
      event(taskId, 'retry', `${unit.id} 响应丢失后重试${input.strategy === 'baseline' ? '，朴素基线生成新的付款标识' : '，保留同一逻辑请求和付款标识'}。`);
      await delay(stepDelayMs);
      return buyOnce(taskId, unit);
    }
  }

  function resultFromRequests(id, summary) {
    const assets = db.prepare("SELECT data FROM requests WHERE task_id = ? AND status = 'completed'").all(id).map(r => parse(r.data)).filter(Boolean);
    return { summary: summary || summarizeUnits(assets), assets };
  }

  async function drainBudgetQueue(taskId) {
    if (closed || draining.has(taskId)) return;
    draining.add(taskId);
    try {
      const spec = parse(requireRow(taskId).input);
      const waiting = db.prepare("SELECT unit_id,asset,amount FROM requests WHERE task_id=? AND status='waiting_budget' ORDER BY rowid").all(taskId);
      for (const item of waiting) {
        if (closed) return;
        const task = requireRow(taskId);
        const mandate = getMandateRow(task.mandate_id);
        if (!task.revoked_at && !mandate?.revoked_at && (!mandate?.expires_at || mandate.expires_at > now())
          && task.created_at.slice(0, 10) === now().slice(0, 10) && task.budget - task.spent >= item.amount
          && task.budget - task.spent - task.reserved < item.amount) break;
        try { await buyOnce(taskId, unitFrom(spec, item.unit_id ?? item.asset)); }
        catch (error) {
          if (error.code === 'WAITING_BUDGET') break;
          // The request's payment or admission path already records the outcome.
        }
      }
    } finally { draining.delete(taskId); }
  }

  function queuedCount(taskId) {
    return db.prepare("SELECT count(*) AS count FROM requests WHERE task_id=? AND status='waiting_budget'").get(taskId).count;
  }

  async function resumeBudgetQueue(taskId) {
    if (closed || running.has(taskId) || recovering.has(taskId) || draining.has(taskId)) return;
    if (requireRow(taskId).status !== 'waiting_budget') return;
    await drainBudgetQueue(taskId);
    if (closed) return;
    const row = requireRow(taskId);
    const result = resultFromRequests(taskId);
    const complete = result.assets.length === parse(row.input).units.length;
    const status = row.revoked_at ? 'revoked' : queuedCount(taskId) ? 'waiting_budget'
      : complete ? 'completed' : result.assets.length ? 'partial' : 'failed';
    db.prepare('UPDATE tasks SET status=?, result=?, error=? WHERE id=?')
      .run(status, JSON.stringify(result), status === 'waiting_budget' ? '部分请求正在等待可用预算。' : complete || row.revoked_at ? null : '部分数据未交付，请查看审计记录。', taskId);
    if (status !== 'waiting_budget') event(taskId, 'finished', `预算队列处理结束：取得 ${result.assets.length} 份数据。`, { status });
  }

  async function runTask(id) {
    const input = parse(requireRow(id).input);
    const units = input.units.map(unitId => input.workload === 'hours'
      ? { id: unitId, asset: 'BTC', hour: Number(unitId.split(':')[1]) }
      : { id: unitId, asset: unitId, hour: null });
    db.prepare("UPDATE tasks SET status = 'running' WHERE id = ?").run(id);
    event(id, 'started', `${input.agentMode !== 'scripted' ? '真实 LLM' : '固定脚本规划器'}开始执行任务。`, { agentMode: input.agentMode, settlementMode: input.settlementMode, workload: input.workload });
    const errors = [];
    const safely = async unit => {
      try { return await getMarketData(id, unit); }
      catch (error) { if (error.code !== 'WAITING_BUDGET') errors.push(error); return null; }
    };
    let agentSummary;
    try {
      await delay(stepDelayMs / 2);
      if (closed) return;
      if (input.agentMode !== 'scripted') {
        const result = await agentRunner({ agentMode: input.agentMode, prompt: input.prompt, assets: input.assets,
          getMarketData: value => getMarketData(id, value),
          onModelUsage: call => {
            if (closed) return;
            const detail = modelFeeEntry(call, modelRates);
            saveFeeEntry.run(id, 'model_call', String(call.round), now(), JSON.stringify(detail));
          },
          onEvent: (...args) => {
            if (closed) return;
            const value = args[0];
            if (typeof value === 'object') event(id, value.type ?? 'agent', value.message ?? JSON.stringify(value), value.details);
            else event(id, value ?? 'agent', typeof args[1] === 'string' ? args[1] : String(value), args[2]);
          },
        });
        agentSummary = typeof result === 'string' ? result : result?.summary;
      } else if (input.scenario === 'concurrent') {
        event(id, 'parallel', '同时发起全部数据请求，检验累计预算的并发保护。');
        await Promise.all(units.map(safely));
      } else if (input.scenario === 'stress_duplicate_retry') {
        event(id, 'duplicate_injected', `同时提交四次 ${units[0].id} 请求，逻辑任务相同。`);
        await Promise.all(Array.from({length:4}, () => safely(units[0])));
        for (const unit of units.slice(1)) await safely(unit);
      } else if (input.scenario === 'duplicate') {
        if (input.workload === 'hours') {
          for (const unit of units) { if (closed) return; await safely(unit); await safely(unit); }
        } else {
          event(id, 'duplicate_injected', `同时提交两次 ${units[0].id} 请求，逻辑任务相同。`);
          await Promise.all([safely(units[0]), safely(units[0])]);
          for (const unit of units.slice(1)) { await delay(stepDelayMs / 2); if (closed) return; await safely(unit); }
        }
      } else if (input.scenario === 'revoke_pending') {
        if (input.workload === 'hours') {
          for (const unit of units.slice(0, 5)) { if (closed) return; await safely(unit); await delay(stepDelayMs / 2); }
          if (closed) return;
          revokeTask(id);
          for (const unit of units.slice(5)) { await delay(stepDelayMs / 2); if (closed) return; await safely(unit); }
        } else {
          const pending = safely(units[0]);
          await delay(stepDelayMs / 2);
          if (closed) return;
          revokeTask(id);
          await pending;
          for (const unit of units.slice(1)) { await delay(stepDelayMs / 2); if (closed) return; await safely(unit); }
        }
      } else {
        for (const unit of units) { if (closed) return; await safely(unit); await delay(stepDelayMs / 2); }
      }
      if (closed) return;
      await drainBudgetQueue(id);
      if (closed) return;
      const result = resultFromRequests(id, agentSummary);
      const row = requireRow(id);
      const status = row.revoked_at ? 'revoked' : queuedCount(id) ? 'waiting_budget'
        : result.assets.length === units.length ? 'completed' : result.assets.length ? 'partial' : 'failed';
      db.prepare('UPDATE tasks SET status = ?, result = ?, error = ? WHERE id = ?')
        .run(status, JSON.stringify(result), errors.length ? [...new Set(errors.map(e => e.message))].join('；') : null, id);
      if (status !== 'waiting_budget') event(id, 'finished', `任务结束：取得 ${result.assets.length}/${units.length} 份数据。`, { status });
    } catch (error) {
      if (closed) return;
      const result = resultFromRequests(id);
      db.prepare('UPDATE tasks SET status = ?, result = ?, error = ? WHERE id = ?')
        .run(requireRow(id).revoked_at ? 'revoked' : result.assets.length ? 'partial' : 'failed', JSON.stringify(result), error.message, id);
      event(id, 'failed', `任务未完整执行：${error.message}`, { code: error.code ?? 'AGENT_ERROR' });
    }
  }

  function createTask(input) {
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    const resolved = resolveMandateForTask(validate(input));
    const validated = resolved.input;
    const id = randomUUID();
    db.prepare(`INSERT INTO tasks(
      id,input,status,budget,created_at,mandate_id,workload,price,units,mandate_hash,principal,agent_id,mandate_epoch
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, JSON.stringify(validated), 'queued', validated.budgetMicros, now(), validated.mandateId,
        validated.workload, validated.priceMicros, JSON.stringify(validated.units), validated.mandateHash ?? null,
        validated.principal ?? null, validated.agentId ?? null, validated.mandateEpoch ?? null);
    event(id, 'created', resolved.signed ? '任务已创建，用户 EIP-712 授权验证通过。' : '任务已创建（本地实验授权，未使用用户签名）。', {
      priceMicros: validated.priceMicros, simulated: validated.settlementMode === 'simulated', workload: validated.workload,
      mandateId: validated.mandateId, mandateHash: validated.mandateHash ?? null, mandateVerified: resolved.signed,
    });
    const promise = runTask(id).finally(() => running.delete(id));
    running.set(id, promise);
    return getTask(id);
  }

  function interventionBreakdown(row, input, requests, rawPayments) {
    const charges = new Map();
    for (const payment of rawPayments) charges.set(payment.logical_id, (charges.get(payment.logical_id) ?? 0) + 1);
    const breakdown = { duplicateLogicalRequests: 0, paidWithoutDelivery: 0, unresolvedLogicalRequests: 0, revocationIgnoredLogicalRequests: 0, total: 0 };
    for (const request of requests) {
      const count = charges.get(request.logical_id) ?? 0;
      const delivered = request.status === 'completed';
      const admittedAfterRevoke = Boolean(row.revoke_seq && request.admitted_seq && request.admitted_seq > row.revoke_seq);
      if (count > 1) breakdown.duplicateLogicalRequests++;
      else if ((count >= 1 || request.probe_used) && !delivered) breakdown.paidWithoutDelivery++;
      else if (admittedAfterRevoke) breakdown.revocationIgnoredLogicalRequests++;
      else if (!delivered && count === 0 && ['failed', 'unknown'].includes(request.status)) breakdown.unresolvedLogicalRequests++;
    }
    breakdown.total = breakdown.duplicateLogicalRequests + breakdown.paidWithoutDelivery
      + breakdown.unresolvedLogicalRequests + breakdown.revocationIgnoredLogicalRequests;
    return breakdown;
  }

  function getTask(id) {
    const row = requireRow(id);
    const input = parse(row.input);
    const rawRequests = db.prepare('SELECT * FROM requests WHERE task_id = ? ORDER BY rowid').all(id);
    const credited = new Set(db.prepare(`SELECT p.logical_id FROM merchant_payments p JOIN client_receipts c
      ON c.payment_id=p.id WHERE p.task_id=?`).all(id).map(r => r.logical_id));
    const requests = rawRequests.map(r => ({
      id: r.id, logicalId: r.logical_id, asset: r.asset, unitId: r.unit_id ?? r.asset, resourcePath: r.resource_path,
      status: r.status, attempts: r.attempts, amountMicros: r.amount, reservedMicros: r.reserved, data: parse(r.data),
      admittedSequence: r.admitted_seq, probeUsed: r.probe_used === 1, probeTransactionHash: r.probe_tx ?? undefined,
      finalityEvidence: parse(r.finality_evidence),
      deliveryEvidence: parse(r.delivery_evidence),
      paymentStatus: credited.has(r.logical_id) ? 'settled' : r.status === 'expired_unpaid' ? 'expired_unpaid'
        : r.status === 'unknown' ? 'payment_unknown' : r.reserved ? 'reserved' : 'unpaid',
      deliveryStatus: r.status === 'completed' ? (parse(r.delivery_evidence)?.verified ? 'verified' : 'legacy_or_simulated')
        : r.status === 'expired_unpaid' ? 'not_delivered' : r.delivery_evidence ? 'disputed' : 'unconfirmed',
      mandateHash: r.mandate_hash ?? undefined, principal: r.principal ?? undefined,
      agentId: r.agent_id ?? undefined, mandateEpoch: r.mandate_epoch ?? undefined,
    }));
    const rawPayments = db.prepare('SELECT * FROM merchant_payments WHERE task_id = ? ORDER BY settled_seq').all(id);
    const payments = rawPayments.map(p => ({ id: p.id, logicalId: p.logical_id, asset: p.asset, unitId: p.unit_id ?? p.asset, amountMicros: p.amount,
      settledAt: p.settled_at, simulated: !!p.simulated, transactionHash: p.tx_hash || undefined, nonce: p.nonce || undefined,
      admittedSequence: p.admitted_seq, settlementSequence: p.settled_seq,
      mandateHash: p.mandate_hash ?? undefined, principal: p.principal ?? undefined,
      agentId: p.agent_id ?? undefined, mandateEpoch: p.mandate_epoch ?? undefined }));
    const events = db.prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id').all(id).map(e => ({
      id: e.id, at: e.at, type: e.type, message: e.message, details: parse(e.details),
    }));
    const uniquePayments = new Set();
    let duplicatePayments = 0;
    let duplicateMicros = 0;
    for (const p of payments) {
      if (uniquePayments.has(p.logicalId)) { duplicatePayments++; duplicateMicros += p.amountMicros; }
      uniquePayments.add(p.logicalId);
    }
    const settledMicros = payments.reduce((sum, p) => sum + p.amountMicros, 0);
    const completedUnits = requests.filter(r => r.status === 'completed' && r.data).length;
    const totalUnits = input.units?.length ?? input.assets.length;
    const human = interventionBreakdown(row, input, rawRequests, rawPayments);
    const actualManualActions = events.filter(e => ['reconciled', 'manual_recovery'].includes(e.type)).length;
    const budgetDeviationMicros = settledMicros - row.budget;
    const metrics = {
      paymentCount: payments.length, duplicatePayments, duplicateMicros,
      // Signed deviation keeps underspend visible; overspend is its positive part.
      budgetDeviationMicros,
      overspendMicros: Math.max(0, budgetDeviationMicros),
      ledgerDifferenceMicros: settledMicros - row.spent,
      settledMicros, completedAssets: completedUnits, totalAssets: totalUnits,
      completedUnits, totalUnits, completionRate: completedUnits / totalUnits,
      blockedRequests: requests.filter(r => r.status === 'blocked').length,
      postRevokeAdmissions: row.revoke_seq ? events.filter(e => e.type === 'admitted' && e.id > row.revoke_seq).length : 0,
      lateSettlements: row.revoke_seq ? rawPayments.filter(p => p.settled_seq > row.revoke_seq).length : 0,
      actualManualActions,
      estimatedHumanInterventions: human.total,
      // Compatibility aliases for reports produced before the metric split.
      manualInterventions: actualManualActions,
      humanInterventions: human.total, humanInterventionBreakdown: human,
      unknownPayments: requests.filter(r => r.paymentStatus === 'payment_unknown').length,
      waitingRequests: requests.filter(r => r.status === 'waiting_budget').length,
      deliveryDisputes: requests.filter(r => r.deliveryStatus === 'disputed').length,
      expiredUnpaid: requests.filter(r => r.status === 'expired_unpaid').length,
      releasedReservationMicros: events.filter(e => e.type === 'reservation_closed' && e.details?.reason === 'expired_unpaid')
        .reduce((sum, event) => sum + event.details.amountMicros, 0),
      recoveryAttempts: events.filter(e => e.type === 'recovery_started').length,
      recoverySuccesses: events.filter(e => e.type === 'recovery_success').length,
      authorizationProbes: events.filter(e => e.type === 'authorization_state_checked').length,
      authorizationUsedEvidence: requests.filter(r => r.probeUsed).length,
      latencyMs: Math.max(0, Date.parse(events.findLast(e => ['finished', 'failed', 'interrupted'].includes(e.type))?.at ?? now()) - Date.parse(row.created_at)),
      ledgerSource: input.settlementMode === 'simulated' ? 'independent_simulated_merchant' : 'local_known_receipts',
      paymentProtocol: input.settlementMode === 'simulated' ? 'direct_simulation' : 'x402-http-v2',
      reconciliationComplete: input.settlementMode === 'simulated' && !requests.some(r => r.status === 'unknown'),
    };
    const mandate = getMandateRow(row.mandate_id);
    const authorization = input.mandateHash ? {
      chain: mandateChain(row.mandate_id).map(publicMandate),
      type: 'eip712', verified: Boolean(mandate?.verified_at), mandateId: row.mandate_id,
      mandateHash: row.mandate_hash, principal: row.principal, agentId: row.agent_id,
      revocationEpoch: row.mandate_epoch, revokedAt: mandate?.revoked_at ?? undefined,
      validBefore: mandate?.valid_before ?? undefined,
    } : { type: 'local-experiment', verified: false, mandateId: row.mandate_id };
    return { id, ...input, spentMicros: row.spent, reservedMicros: row.reserved, status: row.status,
      createdAt: row.created_at, revokedAt: row.revoked_at, result: parse(row.result), error: row.error,
      authorization, events, requests, payments, metrics,
      reconciliationWarning: input.settlementMode === 'simulated' || !metrics.unknownPayments ? null
        : '仍有付款缺少最终确认的链上证据。这部分预算继续预留，可在请求审计查看。' };
  }

  function listTasks() {
    return db.prepare('SELECT id FROM tasks ORDER BY rowid DESC LIMIT 200').all().map(({ id }) => getTask(id));
  }

  function revokeTask(id) {
    const row = requireRow(id);
    if (row.revoked_at) return getTask(id);
    if (!['queued', 'running', 'interrupted', 'waiting_budget'].includes(row.status)) throw fail('该任务已结束，无需撤销。', 'TASK_FINISHED');
    transaction(() => {
      const seq = event(id, 'revoked', '任务授权已撤销。完整控制策略会拒绝新付款，已获准的付款仍可能完成。');
      db.prepare('UPDATE tasks SET revoked_at = ?, revoke_seq = ? WHERE id = ?').run(now(), seq, id);
      if (parse(row.input).strategy === 'controlled') {
        db.prepare("UPDATE requests SET status='blocked' WHERE task_id=? AND status='waiting_budget'").run(id);
        if (row.status === 'waiting_budget') db.prepare("UPDATE tasks SET status='revoked' WHERE id=?").run(id);
      }
    });
    return getTask(id);
  }

  async function resolveFinality(taskId, request) {
    if (!liveFinalityProbe || checking.has(request.id) || inFlight.has(request.logical_id)) return;
    checking.add(request.id);
    try {
      db.prepare('UPDATE requests SET probe_at=? WHERE id=?').run(now(), request.id);
      const evidence = await liveFinalityProbe({
        taskId, logicalId:request.logical_id, paymentId:request.logical_id, transactionHint:request.settlement_hint,
      });
      if (closed || inFlight.has(request.logical_id)) return;
      const current = db.prepare('SELECT * FROM requests WHERE id=?').get(request.id);
      if (current?.status !== 'unknown' || !current.reserved) return;
      if (evidence?.outcome === 'settled' && evidence.transfer?.verified && evidence.amountMicros === current.amount) {
        const payment = recordLivePayment(taskId, current, {
          amountMicros:current.amount, transactionHash:evidence.transactionHash, nonce:evidence.nonce, paymentId:evidence.paymentId, chainVerified:true,
        });
        transaction(() => {
          creditPayment(taskId, current.id, payment);
          db.prepare('UPDATE requests SET probe_used=1,probe_tx=?,finality_evidence=? WHERE id=?')
            .run(evidence.transactionHash, JSON.stringify(evidence), current.id);
          if (!current.delivery_evidence) markDeliveryDispute(taskId, current, {
            transactionHash:evidence.transactionHash, deliveryEvidence:{ verified:false, dataValid:false, receiptValid:false, bindingValid:false, reason:'settled_delivery_unconfirmed' },
          });
          event(taskId, 'late_settlement_confirmed', `${current.asset} 原付款已在链上最终确认；数据交付仍需原请求证明。`,
            {logicalId:current.logical_id, transactionHash:evidence.transactionHash});
        });
      } else if (evidence?.outcome === 'expired_unpaid' && evidence.used === false && evidence.amountMicros === current.amount
        && evidence.finalizedBlock?.timestamp >= evidence.validBefore) {
        transaction(() => {
          if (db.prepare('SELECT id FROM merchant_payments WHERE id=?').get(current.logical_id)) return;
          releaseReservation(taskId, current.id, 'expired_unpaid');
          db.prepare("UPDATE requests SET status='expired_unpaid',finality_evidence=? WHERE id=?").run(JSON.stringify(evidence), current.id);
          event(taskId, 'authorization_expired_unpaid', `${current.asset} 原授权已过期且最终确认未使用，释放预算。`,
            {logicalId:current.logical_id, finalizedBlock:evidence.finalizedBlock, validBefore:evidence.validBefore});
        });
      }
    } catch {
      if (!closed) event(taskId, 'finality_probe_failed', '暂时无法取得可靠的链上证据，保留原预算预留。', {logicalId:request.logical_id});
    } finally { checking.delete(request.id); }
  }

  let autoReconcileRunning = false;
  async function reconcilePendingPayments() {
    if (closed || autoReconcileRunning) return;
    autoReconcileRunning = true;
    try {
      const due = new Date(Date.now() - Math.max(0, autoReconcileIntervalMs)).toISOString();
      const candidates = db.prepare(`SELECT r.* FROM requests r JOIN tasks t ON t.id=r.task_id
        WHERE r.status='unknown' AND r.reserved>0 AND (r.probe_at IS NULL OR r.probe_at<=?)
        ORDER BY r.probe_at, r.rowid LIMIT 8`).all(due);
      const tasks = new Set();
      for (const request of candidates) {
        if (closed) return;
        if (running.has(request.task_id) || recovering.has(request.task_id)) continue;
        await resolveFinality(request.task_id, request);
        tasks.add(request.task_id);
      }
      if (closed) return;
      for (const row of db.prepare("SELECT id FROM tasks WHERE status='waiting_budget' ORDER BY rowid LIMIT 8").all()) tasks.add(row.id);
      for (const id of tasks) {
        if (closed) return;
        await resumeBudgetQueue(id);
      }
    } finally { autoReconcileRunning = false; }
  }
  const reconcileTimer = autoReconcileIntervalMs > 0
    ? setInterval(() => { void reconcilePendingPayments().catch(() => {}); }, Math.max(1000, autoReconcileIntervalMs))
    : null;
  reconcileTimer?.unref();

  async function reconcileTask(id) {
    const row = requireRow(id);
    const before = row.spent;
    const simulated = parse(row.input).settlementMode === 'simulated';
    transaction(() => {
      const payments = db.prepare('SELECT * FROM merchant_payments WHERE task_id = ?').all(id);
      for (const payment of payments) {
        db.prepare('INSERT OR IGNORE INTO client_receipts(payment_id,task_id,amount) VALUES(?,?,?)').run(payment.id, id, payment.amount);
        const request = db.prepare('SELECT * FROM requests WHERE task_id = ? AND logical_id = ?').get(id, payment.logical_id);
        if (request?.reserved) {
          db.prepare('UPDATE tasks SET reserved = reserved - ? WHERE id = ?').run(request.reserved, id);
          db.prepare('UPDATE requests SET reserved = 0 WHERE id = ?').run(request.id);
        }
        // Accounting reconciliation is not data delivery: unknown stays unknown until fetched.
      }
      const total = db.prepare('SELECT COALESCE(SUM(amount),0) AS total FROM client_receipts WHERE task_id = ?').get(id).total;
      db.prepare('UPDATE tasks SET spent = ? WHERE id = ?').run(total, id);
      event(id, 'reconciled', simulated ? '已按独立模拟商户账本对账；已结算付款计入支出，未确认付款继续保留预留。' : '已按已知支付回执对账；随后探测未知请求的链上授权状态。', { beforeMicros: before, afterMicros: total, source: simulated ? 'merchant_ledger' : 'known_receipts_plus_authorization_probe' });
    });
    if (!simulated && liveFinalityProbe) {
      const unknowns = db.prepare("SELECT * FROM requests WHERE task_id=? AND status='unknown' AND reserved>0").all(id);
      for (const request of unknowns) {
        if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
        await resolveFinality(id, request);
      }
      await resumeBudgetQueue(id);
    } else if (!simulated && liveProbe) {
      const discovered = [];
      const unknowns = db.prepare("SELECT * FROM requests WHERE task_id = ? AND status = 'unknown' ORDER BY rowid").all(id);
      for (const request of unknowns) {
        try {
          const evidence = await liveProbe({ taskId: id, logicalId: request.logical_id, paymentId: request.logical_id });
          if (evidence?.used) {
            db.prepare('UPDATE requests SET probe_used = 1, probe_tx = ?, probe_at = ? WHERE id = ?')
              .run(evidence.transactionHash ?? null, now(), request.id);
            event(id, 'onchain_settlement_discovered', `${request.asset} 的授权已在链上使用；结算已知，但数据交付仍未确认。`, {
              logicalId: request.logical_id, transactionHash: evidence.transactionHash ?? null, used: true,
            });
            discovered.push({ logicalId: request.logical_id, transactionHash: evidence.transactionHash ?? null });
          } else {
            event(id, 'authorization_unused', `${request.asset} 的授权尚未在链上使用；保留原预留。`, {
              logicalId: request.logical_id, used: false,
            });
          }
        } catch (error) {
          event(id, 'authorization_probe_failed', `${request.asset} 的授权状态探测失败；保留原状态。`, {
            logicalId: request.logical_id, code: error.code ?? 'PROBE_ERROR',
          });
        }
      }
      if (discovered.length) event(id, 'chain_reconciliation', `发现 ${discovered.length} 笔链上已结算但未交付的请求。`, { discovered });
    }
    return getTask(id);
  }

  async function recoverTask(id) {
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    const row = requireRow(id);
    if (running.has(id) || recovering.has(id) || ['queued', 'running'].includes(row.status))
      throw fail('任务正在执行或恢复，请等待当前操作完成。', 'TASK_BUSY');
    if (parse(row.input).settlementMode !== 'base-sepolia')
      throw fail('原授权恢复适用于 x402 测试网请求；模拟实验使用原有重试与对账。', 'RECOVERY_NOT_ALLOWED');
    const requests = db.prepare("SELECT id FROM requests WHERE task_id = ? AND status = 'unknown'").all(id);
    if (!requests.length) return getTask(id);
    if (!livePurchase) throw fail('尚未配置 Base Sepolia 支付适配器。', 'NOT_CONFIGURED');
    recovering.add(id);
    db.prepare("UPDATE tasks SET status = 'running' WHERE id = ?").run(id);
    event(id, 'manual_recovery', '开始恢复已有未知付款；不会新增任务请求，也不会重新调用模型。', { requests: requests.length });
    try {
      const errors = [];
      for (const request of requests) {
        if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
        try { await recoverLiveRequest(id, request.id, { manual: true }); }
        catch (error) { if (closed) throw error; errors.push(error.message); }
      }
      if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
      const current = requireRow(id);
      const input = parse(current.input);
      const result = resultFromRequests(id);
      const complete = result.assets.length === input.units.length;
      const status = current.revoked_at ? 'revoked' : queuedCount(id) ? 'waiting_budget' : complete ? 'completed' : result.assets.length ? 'partial' : 'failed';
      const error = errors.length ? [...new Set(errors)].join('；') : complete ? null : `${input.units.length - result.assets.length} 份数据仍未交付；恢复只处理已有未知付款，不新增授权。`;
      db.prepare('UPDATE tasks SET status = ?, result = ?, error = ? WHERE id = ?').run(status, JSON.stringify(result), error, id);
      event(id, 'finished', `恢复结束：取得 ${result.assets.length}/${input.units.length} 份数据。`, { status, recovery: true, unresolved: errors.length });
      return getTask(id);
    } finally { recovering.delete(id); }
  }

  async function runComparison(input = {}) {
    const spec = validate({ ...input, agentMode: 'scripted', settlementMode: 'simulated', strategy: 'controlled' });
    const tasks = STRATEGIES.map(strategy => createTask({ ...spec, strategy }));
    await Promise.all(tasks.map(task => running.get(task.id)));
    if (closed) throw fail('实验引擎已关闭。', 'CLOSED');
    const comparison = { id: randomUUID(), createdAt: now(), scenario: spec.scenario, workload: spec.workload,
      budgetMicros: spec.budgetMicros, priceMicros: spec.priceMicros, units: spec.units,
      settlementMode: 'simulated', runs: tasks.map(task => getTask(task.id)) };
    db.prepare('INSERT INTO comparisons(id,created_at,result) VALUES(?,?,?)').run(comparison.id, comparison.createdAt, JSON.stringify(comparison));
    return comparison;
  }

  function listComparisons() {
    return db.prepare('SELECT result FROM comparisons ORDER BY rowid DESC LIMIT 50').all().map(row => parse(row.result));
  }

  async function waitForTask(id) {
    requireRow(id);
    await running.get(id);
    return getTask(id);
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(reconcileTimer);
    db.close();
  }

  return {
    createTask, listTasks, getTask, revokeTask, reconcileTask, recoverTask,
    getTaskFees, recordNetworkFees, reconcilePendingPayments,
    registerMandate, getMandate, listMandates, revokeMandate,
    runComparison, listComparisons, waitForTask, close,
  };
}
