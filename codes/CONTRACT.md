# 实现契约（Implementation Contract）

> 中文专业翻译见文末；代码标识符、字段名、状态名与 API 路径保持英文。

Local Node22 ESM app. All currency uses integer micro-USDC (1 USDC = 1,000,000). Price per unique data request defaults to 1000 micro-USDC, budget default 5000. Synthetic BTC/ETH/SOL snapshot.

Task/request/authorization/revocation state diagrams: [STATE.md](STATE.md).

## Engine (`server/engine.js`)
Export `createEngine({dbPath, stepDelayMs=400, agentRunner, livePurchase, liveProbe, env, allowUnsignedLiveMandates=false}={})`. `allowUnsignedLiveMandates` is an explicit integration-test escape hatch only; production startup must leave it false.
Methods: `createTask(input)` => task immediately and starts async work; `listTasks()`; `getTask(id)`; `revokeTask(id)`; `reconcileTask(id)`; `recoverTask(id)`; `registerMandate(envelope)`; `getMandate(id)`; `listMandates()`; `revokeMandate(id,envelope)`; `waitForTask(id)`; `runComparison(input)`; `listComparisons()`; `close()`.
Input: {prompt, assets:['BTC','ETH','SOL'], budgetMicros:5000, perTxCapMicros?, dailyCapMicros?, mandateId:'local-default', strategy:'controlled'|'idempotent'|'baseline', scenario:'normal'|'lost_response'|'timeout_after_payment'|'duplicate'|'concurrent'|'revoke_pending', agentMode:'scripted'|'bailian'|'openai', settlementMode:'simulated'|'base-sepolia'}.
Task includes `authorization:{type:'eip712'|'local-experiment',verified,mandateId,mandateHash?,principal?,agentId?,revocationEpoch?}` in addition to events/requests/payments/result/metrics. Signed task/request/payment rows persist the same mandate hash, principal, agent ID and epoch.
status: queued,running,completed,partial,revoked,failed,interrupted.
Events: {id,at,type,message,details?}. Requests: {id,logicalId,asset,status,attempts,amountMicros,reservedMicros,admittedSequence,data?}. Payments: {id,logicalId,asset,amountMicros,settledAt,transactionHash?,simulated:true|false,admittedSequence,settlementSequence}.
Metrics include {paymentCount,duplicatePayments,duplicateMicros,budgetDeviationMicros,overspendMicros,ledgerDifferenceMicros,completedAssets,totalAssets,completionRate,blockedRequests,postRevokeAdmissions,lateSettlements,actualManualActions,estimatedHumanInterventions,unknownPayments,recoveryAttempts,recoverySuccesses,ledgerSource,paymentProtocol,reconciliationComplete}. `budgetDeviationMicros = settledMicros - initial task budget` is signed; `overspendMicros = max(0, budgetDeviationMicros)`. `actualManualActions` counts explicit reconcile/recover actions, while `estimatedHumanInterventions` counts affected logical requests likely to need a person. The legacy aliases `manualInterventions` and `humanInterventions` remain for report compatibility.
Result: {summary,assets:[{symbol,price,change24h,volume24h,source:'synthetic'}]} (extra fields okay).
Comparison: {id,createdAt,scenario,budgetMicros,settlementMode:'simulated',runs:[task summaries with metrics,strategy,id]}.
No hardcoded outcome metrics. Atomic reserve, deterministic idempotency per task+asset+snapshot. Simulated merchant/controller use separate tables in one database; real merchant uses its own database. The engine's live payment table contains only locally known receipts, not independent merchant truth. Simulated reconciliation reads the merchant table; live reconciliation only acknowledges known receipts. Unknown reservations stay held. Do not claim default simulated payments ran x402 HTTP or a blockchain.

## Signed mandate (`server/mandate.js`)

EIP-712 domain is fixed to `{name:'AgentPay Lab',version:'1',chainId:84532}`. `AgentMandate` binds mandate ID, principal, agent ID, exact resource-list hash, payee, network, asset, per-call/task/daily caps, validity window, bytes32 nonce and revocation epoch. Registration verifies an EOA signature, rejects expired mandates and enforces unique `(principal,nonce)`. Base Sepolia tasks require a registered verified mandate whose agent, resources, payee, network, asset and caps match. Every new admission rechecks hash, validity, revocation epoch, resource and amount.

Signed mandates require the full `controlled` strategy; reject baseline/idempotent instead of pretending that a weak strategy still ran. Weak three-arm comparisons use the explicitly labelled unsigned simulated mandate. Principal signing is separate from the x402 payer wallet; never expose or reuse either private key across the boundary.

`RevokeMandate` binds mandate ID, principal, original nonce, incremented epoch and revocation timestamp. Accept only the original principal signature and a timestamp within five minutes. Revocation stops future admissions but cannot undo settled transfers; already admitted unknown payments may recover only with their original x402 authorization. This is a local SQLite registry, not an on-chain revocation contract. Full details: `MANDATE.md`.

Live mode permits all six scenarios with `controlled` + `scripted`; real LLM permits only `normal`. Comparison always uses scripted simulation, never weak policies on chain. On a live unknown outcome, attempt recovery at most once automatically per request, then allow explicit manual recovery. Recovery reuses admission, logical/payment ID, signature and reservation; no fresh signing, admission or reservation. Recovery of previously admitted requests is allowed after revoke. `recoverTask` processes existing unknown requests only, does not rerun the LLM or create unstarted requests, and builds a data summary. Restart retains unknown reservations and marks unfinished tasks interrupted.

For live data, `lateSettlements` means a receipt was recorded after revoke, not that the chain transfer happened after revoke. Zero ledger difference cannot exclude unknown payments. `actualManualActions` counts explicit reconciliation and manual recovery; `estimatedHumanInterventions` is a separate affected-request proxy. Completion measures data coverage, not analysis quality.

`agentRunner({agentMode,prompt,assets,getMarketData,onEvent})` returns {summary,assets}; getMarketData(asset) is trusted callback enforcing task policy. Current user-facing real model mode is `bailian` (DASHSCOPE_API_KEY / DASHSCOPE_BASE_URL / DASHSCOPE_MODEL), using Qwen Chat Completions tools; `openai` remains a legacy API/test compatibility mode. `livePurchase({taskId,logicalId,paymentId,asset,recoveryOnly,fault,onEvent})` => {data,transactionHash,amountMicros,network,receipt,paymentId} is optional; reject live if not injected. `fault` is undefined, `lost_response` or `timeout_after_payment`. Never silently downgrade live/model requests.

## Adapters (`server/adapters.js` and optional `server/live-merchant.js`)
Export `getAdapterStatus()` => {bailian:{configured,verified,model,baseURL,reason},openai:{configured,verified,model},x402:{configured,verified,network,reason}}; configured is not connectivity proof and verified remains false here. Export `runBailianAgent`, legacy `runOpenAIAgent`, `createLivePurchaser` and `purchaseLiveData` with the engine callback contract above. Exact compatibility with installed official x402 v2 SDK required. Network is fixed to Base Sepolia `eip155:84532`, exact 1000 micro-USDC to configured payee. Merchant uses the same fixed synthetic data.

Buyer executes real 402 challenge, validates resource/network/token/payee/amount before signing, persists authorization before send, forbids redirects and never signs a second payment in response to another 402. `recoveryOnly` requires persisted original headers; absent/corrupt authorization stays unknown. Bind authorization to task/logical ID, payer, resource, payee, amount and network. Events disclose public identifiers and signature hashes only, never keys or reusable signed headers.

Live faults discard an actual successful settlement HTTP response before buyer acceptance. Persist a once-only marker per authorization. Timeout injection is a controlled response discard, not real deadline expiry or chain latency. Merchant caches settled receipt/body by payment identifier and full payload fingerprint; same-authorized retry can return the original result without settling again. A merchant `pending` row remains fail-closed; rejected verification, uncertain settlement and settlement-before-persistence crashes are not automatically reconciled. Never delete unknown state or create new signatures to force progress.

`server/chain.js`: `checkTestnet()` is read-only (facilitator support, RPC chain/balance, merchant 402 quote); `verifyTestnetPayment()` checks a known successful tx on chain 84532 and one matching test-USDC Transfer by payer/payee/amount. It does not discover unknown transactions, prove their absence, or bind a transfer to an authorization nonce. Evidence describes this scope explicitly.

Startup may start the configured local merchant but never signs, funds or creates wallets. `npm run live:setup -- --create-wallets` is an explicit local setup action; it preserves existing configured keys, fills missing dedicated-wallet values and writes `.env` with mode 0600. `live:preflight` and `live:check` send no payment; only an explicit UI task or `live:check -- --pay` authorizes a payment. Repeated smoke checks keep the same ID; no new ID to bypass unknown outcomes. No secrets in status responses or logs.

## HTTP (`server/index.js`, root ownership)
GET /api/config => {priceMicros:1000,defaultBudgetMicros:5000,assets,scenarios,strategies,adapters:{...}}
GET /api/mandates => verified public mandate records; POST /api/mandates => verify/register signed envelope
GET /api/mandates/:id => public mandate state; POST /api/mandates/:id/revoke => verify/register signed revocation
GET /api/tasks => array; POST /api/tasks => task (201), validation errors JSON {error}
GET /api/tasks/:id => task; POST /api/tasks/:id/revoke => task; POST /api/tasks/:id/reconcile => task
POST /api/tasks/:id/recover => task after bounded original-authorization recovery
GET /api/x402/preflight => read-only checks and readiness; no signing/payment
POST /api/tasks/:id/verify-chain => evidence for known hashes; GET /api/tasks/:id/chain-evidence => last saved evidence
GET /api/comparisons => array; POST /api/comparisons => comparison (await)
GET /api/tasks/:id/export?format=json|csv => download
Frontend polls /api/tasks/:id only while running. All fields escaped (no user text in innerHTML unescaped).

## Frontend (`public/*`, frontend owner)
Chinese midterm console, name AgentPay Lab. Functional task form, strategy/scenario/agent/settlement/mandate settings, JSON import for signed mandate or revocation, precise micro-USDC display, run/revoke/reconcile/recover/verify/export controls, task history, protocol timeline, request/payment inspection, analysis result, comparison experiments. Show `EIP-712 已验证` versus `本地实验授权`; never imply the latter is user-signed. Clear synthetic-data, simulated-vs-testnet and scripted-vs-LLM badges. Explain known-receipt vs independently checked Transfer evidence; no pre-invented metrics or claims of general recovery. Helpful empty/loading/error and unavailable config states. Responsive.

---

## 中文专业翻译（全文）

### 引擎（`server/engine.js`）

本应用为本地 Node 22 ESM 应用。所有金额使用整数 **micro-USDC**（1 USDC = 1,000,000 micro-USDC）。每个唯一数据请求的默认价格为 1000 micro-USDC，默认任务预算为 5000。使用 BTC/ETH/SOL 合成快照。任务、请求、支付授权和撤销的状态图见 [STATE.md](STATE.md)。

导出 `createEngine({dbPath, stepDelayMs=400, agentRunner, livePurchase, liveProbe, env, allowUnsignedLiveMandates=false}={})`。`allowUnsignedLiveMandates` 仅作为显式集成测试的逃生口；生产启动必须保持为 `false`。

方法：`createTask(input)` 立即返回任务并异步执行；`listTasks()` 列出任务；`getTask(id)` 读取任务；`revokeTask(id)` 撤销任务；`reconcileTask(id)` 对账；`recoverTask(id)` 恢复；`registerMandate(envelope)` 登记签名授权；`getMandate(id)` / `listMandates()` 读取授权；`revokeMandate(id,envelope)` 执行签名撤销；`waitForTask(id)` 等待任务结束；`runComparison(input)` 运行三臂对照；`listComparisons()` 列出对照；`close()` 关闭引擎。

输入字段：`prompt` 任务描述；`assets` 资产列表；`budgetMicros` 任务预算；`perTxCapMicros` 单笔上限；`dailyCapMicros` 日限额；`mandateId` 授权标识；`strategy` 为 `controlled` / `idempotent` / `baseline`；`scenario` 为六类故障场景；`agentMode` 为 `scripted` / `bailian` / `openai`；`settlementMode` 为 `simulated` / `base-sepolia`。

任务除 `events`、`requests`、`payments`、`result`、`metrics` 外，还包含 `authorization:{type:'eip712'|'local-experiment',verified,mandateId,mandateHash?,principal?,agentId?,revocationEpoch?}`。已签名任务的 task/request/payment 行会持久化相同的 mandate hash、principal、agent ID 和 epoch。

状态：`queued`（排队）、`running`（运行中）、`completed`（完成）、`partial`（部分完成）、`revoked`（已撤销）、`failed`（失败）、`interrupted`（中断）。

事件 `Events` 字段为 `{id,at,type,message,details?}`；请求 `Requests` 为 `{id,logicalId,asset,status,attempts,amountMicros,reservedMicros,admittedSequence,data?}`；支付 `Payments` 为 `{id,logicalId,asset,amountMicros,settledAt,transactionHash?,simulated,admittedSequence,settlementSequence}`。

指标包含 `paymentCount`、`duplicatePayments`、`duplicateMicros`、`budgetDeviationMicros`、`overspendMicros`、`ledgerDifferenceMicros`、`completedAssets`、`totalAssets`、`completionRate`、`blockedRequests`、`postRevokeAdmissions`、`lateSettlements`、`actualManualActions`、`estimatedHumanInterventions`、`unknownPayments`、`recoveryAttempts`、`recoverySuccesses`、`ledgerSource`、`paymentProtocol`、`reconciliationComplete`。`budgetDeviationMicros = settledMicros - 初始任务预算`，带符号；`overspendMicros = max(0, budgetDeviationMicros)`。`actualManualActions` 统计显式对账/恢复操作；`estimatedHumanInterventions` 统计预计需要人工处理的受影响逻辑请求。旧别名 `manualInterventions` 和 `humanInterventions` 保留用于报告兼容。

结果 `Result`：`{summary,assets:[{symbol,price,change24h,volume24h,source:'synthetic'}]}`，允许额外字段。对照 `Comparison`：`{id,createdAt,scenario,budgetMicros,settlementMode:'simulated',runs:[带 metrics、strategy、id 的任务摘要]}`。

不得硬编码结果指标。预留在事务中原子完成；幂等键按 task + asset + snapshot 确定。模拟商户与控制器使用同一数据库的不同表；真实商户使用独立数据库。引擎的真实付款表只包含本地已知回执，不代表商户的独立真相。模拟对账读取商户表；真实对账只确认已知回执。未知付款的预留会一直保留。**不得声称默认模拟付款执行了 x402 HTTP 或区块链交易。**

### 签名 mandate（`server/mandate.js`）

EIP-712 domain 固定为 `{name:'AgentPay Lab',version:'1',chainId:84532}`。`AgentMandate` 绑定 mandate ID、principal、agent ID、精确资源列表哈希、收款人、网络、资产、单笔/任务/每日上限、有效期窗口、bytes32 nonce 和撤销 epoch。登记时验证 EOA 签名，拒绝过期 mandate，并强制 `(principal,nonce)` 唯一。Base Sepolia 任务必须使用已登记且验证通过的 mandate，并且 agent、资源、收款人、网络、资产和上限都必须匹配。每次新的请求准入都会重新检查 hash、有效期、撤销 epoch、资源和金额。

签名 mandate 必须使用完整的 `controlled` 策略；baseline/idempotent 会被拒绝，而不是假装弱策略仍然运行。弱三臂对照使用明确标记的未签名模拟授权。principal 签名与 x402 付款钱包分开；绝不跨边界暴露或复用任一私钥。

`RevokeMandate` 绑定 mandate ID、principal、原 nonce、递增后的 epoch 和撤销时间。只接受原 principal 的签名，且时间戳必须在五分钟内。撤销停止未来准入，但不能撤回已经结算的转账；已经准入但结果未知的付款只能用原 x402 授权恢复。这是本地 SQLite registry，不是链上撤销合约。完整细节见 `MANDATE.md`。

真实模式允许六类场景，但只允许 `controlled` + `scripted`；真实 LLM 只允许 `normal`。对照实验始终使用脚本化模拟，绝不在链上运行弱策略。真实付款结果未知时，每个请求最多自动恢复一次，之后允许显式手动恢复。恢复复用准入、逻辑/付款 ID、签名和预留；不重新签名、不重新准入、不新增预留。撤销后允许恢复此前已准入的请求。`recoverTask` 只处理已有的 unknown 请求，不重新运行 LLM，也不创建尚未开始的请求，并生成数据摘要。服务重启后保留 unknown 预留，未完成任务标记为 interrupted。

对于真实数据，`lateSettlements` 表示撤销之后才记录到回执，而不是链上转账发生在撤销之后。账差为零不能排除未知付款。`actualManualActions` 统计显式对账和手动恢复；`estimatedHumanInterventions` 是独立的受影响请求代理指标。完成度衡量数据覆盖，不衡量分析质量。

`agentRunner({agentMode,prompt,assets,getMarketData,onEvent})` 返回 `{summary,assets}`；`getMarketData(asset)` 是执行任务策略的受信回调。当前面向用户的真实模型模式是 `bailian`（`DASHSCOPE_API_KEY` / `DASHSCOPE_BASE_URL` / `DASHSCOPE_MODEL`），使用千问 Chat Completions 工具调用；`openai` 保留为旧 API/测试兼容模式。`livePurchase({taskId,logicalId,paymentId,asset,recoveryOnly,fault,onEvent})` 返回 `{data,transactionHash,amountMicros,network,receipt,paymentId}`，是可选的；未注入时必须拒绝真实模式。`fault` 可为 undefined、`lost_response` 或 `timeout_after_payment`。绝不静默降级真实付款或模型请求。

### 适配器（`server/adapters.js` 与可选的 `server/live-merchant.js`）

导出 `getAdapterStatus()`，返回 `bailian`、`openai`、`x402` 的配置状态；`configured` 不是连通性证明，`verified` 在此处保持 `false`。导出 `runBailianAgent`、旧版 `runOpenAIAgent`、`createLivePurchaser` 和 `purchaseLiveData`，遵循上面的引擎回调契约。必须与已安装的官方 x402 v2 SDK 精确兼容。网络固定为 Base Sepolia `eip155:84532`，向配置的收款人支付精确 1000 micro-USDC。商户使用同一份固定合成数据。

买方执行真实的 402 挑战；在签名前校验资源、网络、代币、收款人和金额；发送前先持久化授权；禁止重定向；绝不在收到另一个 402 时签署第二笔付款。`recoveryOnly` 要求已持久化的原始请求头；授权缺失或损坏时保持 unknown。授权绑定任务/逻辑 ID、付款人、资源、收款人、金额和网络。事件只披露公开标识和签名哈希，绝不披露密钥或可复用的已签名请求头。

真实故障会在买方接受之前丢弃一次已经成功的结算 HTTP 响应。每个授权持久化一个一次性故障标记。超时注入是受控的响应丢弃，不是真实截止时间过期或链上延迟。商户按 payment identifier 和完整 payload fingerprint 缓存已结算回执/响应体；同一授权的重试可以返回原结果而不再次结算。商户 `pending` 行保持失败关闭（fail-closed）；验证被拒、结算不确定以及结算后持久化前崩溃不会自动对账。绝不为推进流程而删除 unknown 状态或创建新签名。

`server/chain.js`：`checkTestnet()` 是只读的（facilitator 支持、RPC 链/余额、商户 402 报价）；`verifyTestnetPayment()` 检查链 84532 上一笔已知的成功交易，以及按付款人/收款人/金额匹配的一笔测试 USDC Transfer。它不会发现未知交易、不能证明其不存在，也不能把 Transfer 与授权 nonce 绑定。证据会明确说明这一范围。

启动时可以启动已配置的本地商户，但绝不签名、充值或创建钱包。`npm run live:setup -- --create-wallets` 是显式的本地设置操作；它保留已有配置密钥，补齐缺失的专用钱包值，并以 0600 权限写入 `.env`。`live:preflight` 和 `live:check` 不发付款；只有显式 UI 任务或 `live:check -- --pay` 才授权付款。重复 smoke 检查保持同一 ID；不得通过新 ID 绕过未知结果。状态响应和日志中不得出现密钥。

### HTTP（`server/index.js`，根路由所有权）

`GET /api/config` 返回价格、默认预算、资产、场景、策略和适配器状态；`GET /api/mandates` 返回已验证的公开授权记录，`POST /api/mandates` 验证/登记签名 envelope；`GET /api/mandates/:id` 返回公开授权状态，`POST /api/mandates/:id/revoke` 验证/登记签名撤销；`GET /api/tasks` 返回任务数组，`POST /api/tasks` 创建任务（201，校验错误返回 JSON `{error}`）；`GET /api/tasks/:id`、`POST /api/tasks/:id/revoke`、`POST /api/tasks/:id/reconcile` 分别读取、撤销、对账任务；`POST /api/tasks/:id/recover` 在有界原授权恢复后返回任务；`GET /api/x402/preflight` 执行只读检查与就绪判断，不签名、不付款；`POST /api/tasks/:id/verify-chain` 核验已知哈希，`GET /api/tasks/:id/chain-evidence` 返回最近保存的证据；`GET /api/comparisons` 返回对照数组，`POST /api/comparisons` 创建并等待对照；`GET /api/tasks/:id/export?format=json|csv` 下载导出。

前端只在任务运行期间轮询 `/api/tasks/:id`。所有字段都进行转义（用户文本不得未经转义写入 `innerHTML`）。

### 前端（`public/*`，前端所有权）

中文中期实验台，名称为 AgentPay Lab。包含可用的任务表单、策略/场景/Agent/结算/mandate 设置、签名 mandate 或撤销的 JSON 导入、精确的 micro-USDC 显示、运行/撤销/对账/恢复/核验/导出控件、任务历史、协议时间线、请求/支付检查、分析结果和对照实验。明确展示 `EIP-712 已验证` 与 `本地实验授权`；不得暗示后者是用户签名。清晰标注合成数据、模拟 vs 测试网、脚本 vs LLM。解释「本地已知回执」与「独立核验的 Transfer 证据」的区别；不预造指标，不声称具备通用恢复能力。提供有用的空状态、加载、错误和不可用配置状态。适配不同屏幕。
