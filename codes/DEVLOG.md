# 开发日志（DEVLOG）

## 2026-12-04 — 分层预算委托与反馈验收（本地开发）

- 在现有任务引擎与签名导入 API 增加 v2 父授权绑定、逐级权限收窄、固定额度分配、生命周期累计预算及父级撤销。原 v1 签名语义保留。
- 增加跨任务候补预算重算与授权链审计字段，工作台增加授权链表格和跨任务异常筛选。
- 新增机器可读交付 schema、独立样例签发器、离线验证命令及反馈验收脚本。
- 152/152 自动测试通过；5 轮分层实验、3 条注入链状态分支及 90 个策略对照任务已生成，材料位于父目录final-presentation/feedback-acceptance-2026-12-04/。
- 历史 12 个授权只读复核确认其中 9 个已过期且未使用。3 个已使用授权的历史交易超出默认扫描窗口，保留原已归档交易证据。
- 浏览器服务不可用，实际界面视觉验收仍待完成。新分层能力的真实测试网付款验收待执行。


## 2026-12-01 — Qwen 钱包 Agent 接入、S 系列模拟实验与 GitHub 同步（v0.5.0）

- 升级 `package.json` 至 `0.5.0`，新增 `npm run agent:check`（`scripts/agent-acceptance.js`）。
- 新增独立受控 Agent 运行时与钱包服务：
  - `server/agent-runtime.js`：多轮对话与工具调用循环，区分只读查询与显式付款授权、按轮同步最新受信预算、中断后保留 unknown 付款且不自动重放、脱敏公开消息/事件中的凭据与签名材料。
  - `server/payment-service.js`：账单创建、x402 付款执行、原授权恢复与普通 USDC 转账工具（按稳定 operation ID 与预算约束控制）。
  - `server/agent-http.js` 与前端 `public/agent.js`、`public/agent.css`：会话管理、预算配置、消息幂等 ID 与 Web 交互界面；更新 `server/index.js`、`server/live-merchant.js`、`server/chain.js`、`server/delivery-receipt.js`、`scripts/start-lab.js`、`public/index.html`、`public/app.js` 与 `README.md`。
  - 新增工具使用说明 `AGENT_TOOLS.md`。
- 新增 3 组自动化测试（`test/agent-runtime.test.js`、`test/agent-http.test.js`、`test/payment-service.test.js`），完整自动测试扩展至 **145/145 通过**（原始日志归档于 `reports/qwen-wallet-integration-2026-12-01/tests.log`）。
- 真链验收与模拟对照证据归档：
  - **真链（L）**：`reports/qwen-wallet-integration-2026-12-01/` 记录真实百炼 `qwen-plus` 通过工具完成 1 笔 Base Sepolia 测试 USDC x402 支付（0.001 USDC，`deliveryConfirmed=true`，独立 RPC 核验 `verified=true`，交易 `0x5e763153…29fd`）。
  - **模拟（S）**：`reports/s-series-2026-12-01/` 与复跑 `reports/s-series-rerun-2026-12-01-205731/` 记录 10 个本地模拟场景（S1–S10）× 3 策略共 30 个任务对照：逐次付款重复 7 笔（+0.007 USDC），仅请求幂等重复 0 但并发超支 0.001 且撤销后准入 2 次，完整控制器重复/超支/撤销后新准入均为 0；S8/S9 交付异常触发争议并如实记账。
- **边界与尚未完成项（不得超额宣称）**：
  - 付款钱包测试 ETH 为 0，普通 USDC 转账工具仅通过测试夹具验证，**尚未完成链上成功验收**。
  - S1–S10 属于本地模拟对照，不替代真链故障证据；24 根小时线真链验收与历史未决授权复核仍待完成。
- **仓库维护同步**：在 `StaceyMuffin/AgentPayLab` `main` 分支（基于 `6f2196e`）同步上述 29 个代码、测试、文档与报告文件（提交 `4222e89`），未覆盖或上传本机 `.env` 及运行时 `data/*.sqlite*`。

## 2026-12-01 — x402 待确认付款终态对账、双证据交付与费用分账（提交 `6f2196e`）

- 合并费用分账模块（`server/fees.js`、`test/fees.test.js`）：数据 API 费用沿用原任务预算，模型用量与网络费单独记录，未测量项保持显式标记。
- 实现待确认付款自动终态判定（`server/engine.js`、`server/chain.js`、`server/adapters.js`）：基于最终确认区块与原支付授权对账，确认迟到结算后转支出，确认过期未使用后释放预留并恢复等待队列，证据不足继续 fail-closed。
- 新增双证据交付核验（`server/delivery-receipt.js`、`DELIVERY_RECEIPT.md`）：要求返回数据与受信商户签名收据绑定通过才确认交付，否则记录交付争议并在前端「请求审计」展示。
- 新增本地压力故障场景（`server/stress.js`：网络断开、不完整数据、无效收据、异常并发重试）与回归测试；该提交未新增真链付款证据。

## 2026-11-16 — README 增加接手者与 Agent 交接摘要

- 在 README 首屏加入一段完整交接说明，集中概括当前进展、已实现能力、99 项测试、真链验收结果和仍未完成项。
- 明确接手者/Agent 的建议阅读顺序、首次验证命令、测试币付款授权边界、`.env` 保密要求和 unknown/pending 的安全处理规则。
- 要求后续功能变化同步更新项目清单、测试说明、老师反馈清单、DEVLOG 和相关实验报告，避免代码与口径再次分离。

## 2026-11-16 — 建立项目内容、功能与测试总索引

- 新增 `PROJECT_INVENTORY.md`：集中记录项目定位、已实现功能、核心文件、前端、脚本、数据/SQLite、证据、文档和当前未完成项。
- 新增 `TESTING.md`：按 10 个测试文件列出 99 项测试数量、覆盖能力、关键不变量、T/S/L 证据等级和真实验收状态。
- README 新增“项目说明总入口”、功能实现状态和测试覆盖概览；今后不用从多个零散文档猜测项目包含什么。
- 逐文件实际运行统计为 adapters 17、chain 14、engine 23、fault-rate 4、HTTP 10、mandate 6、reconciliation 5、statistics 4、workload 8、x402-flow 8，共 99 项。

## 2026-11-16 — 英文证据文件增加中文开头说明

- 英文中期报告和两份英文历史归档在文件开头加入中文 HTML 注释，不改变正文渲染。
- 所有 `reports/*.json`、mandate 示例、归一化行情快照和链上证据在首字段加入 `_中文说明`；JSON 标准不支持注释，因此使用合法元数据字段，避免破坏解析。
- 更新 `live-acceptance.js`、`benchmark.js` 和 `scan-transfers.js`，以后重跑生成的 JSON 仍会保留中文说明。
- 更新链上核验、任务导出和 mandate 签名/撤销生成逻辑，使未来生成的 JSON 同样带中文首字段。
- 测试日志开头加入中文 `#` 注释，并更新 `run-tests.js` 以防重跑覆盖。
- CSV 保持标准首行表头，不插入非标准注释；中文口径集中记录在 `reports/README.md`。
- 新增 `JSON_METADATA.md`，列明 npm 锁文件、设计工具 schema 和原始 Binance 数组归档不能直接插字段的原因。

## 2026-11-16 — post-mandate 五类故障真链首轮验收与对账

- 先执行 dry-run，确认 `lost_response,timeout_after_payment,duplicate,concurrent,revoke_pending` 最多创建 12 个授权、花费 0.012 测试 USDC；随后执行同范围的 `--pay`。
- 首轮原始报告写入 `reports/live-acceptance-faults.json`：撤销场景通过（撤销前 1 笔结算、撤销后 0 次准入、2 个请求被阻止）；其余四场景失败，共留下 11 个 unknown，未把“任务完成更少”写成预算控制更好。
- 对 11 个授权逐笔查询 EIP-3009 `authorizationState`：超时场景 BTC 与并发场景 BTC 在首轮报告后确认上链；仅对这 2 个 `used=true` 授权执行商户 pending 对账和原签名恢复，没有新签名或重复付款。
- 独立 RPC Transfer 核验确认 3 笔真实结算（上述 2 笔 + 撤销场景 1 笔），每笔 1,000 micros，共 0.003 测试 USDC；付款余额 19.885 → 19.882，重复扣费 0、超支 0。
- 其余 9 个授权为 `used=false`，但在有效期内不能据此证明“从未提交”；继续保留 pending，不删除、不重签、不重跑。最晚有效期为 `2026-11-16T16:10:47Z`，失效后仍需再次核验。
- 后续对账和三笔交易证据写入 `reports/live-acceptance-faults-reconciliation.json`。本轮只证明撤销场景完整通过，并证明 fail-closed、链上 nonce 对账和原授权恢复有效；不能宣称五类故障全部通过。

## 2026-11-16 — 文档时间线与当前状态校正

- 统一 README 和中英文报告的真链验收时间线：先完成两笔 pre-mandate 正常任务，随后完成 post-mandate 三资产正常验收。
- 当前剩余项统一为五类故障和 24 根小时线负载的 post-mandate 真链验收；不再写成“签名授权合入后尚无任何真链付款”。
- 对更早的 DEVLOG 条目增加“当时状态”标记，保留历史过程但避免被误读为当前结论。
- 修复根目录老师反馈清单指向同目录反馈翻译的相对链接；当前相关 Markdown 本地链接检查全部通过。

## 2026-11-16 — 评估指标与基线授权边界补强

- 新增 `budgetDeviationMicros`：已结算金额减初始任务预算，保留正负号；`overspendMicros` 仍是其正值部分，`ledgerDifferenceMicros` 继续只表示客户端/商户账本差额。
- 将推导的异常影响数拆为 `estimatedHumanInterventions`，将明确触发的 reconcile/manual recovery 次数拆为 `actualManualActions`；保留旧字段兼容历史报告。
- 对照实验 UI、逐次 CSV/JSON 和重复实验 summary 增加新字段；重跑 3 资产、24 小时与 5 次种子化 benchmark。
- 中英文中期报告和老师反馈清单明确：三臂共享 API、任务、预算和故障，但弱策略仅用于本地模拟；签名 mandate 与真实链只允许完整控制器。
- 自动测试 99/99 通过；浏览器脚本与 engine 语法检查通过。

## 2026-11-16 — DIRECTION/CONTRACT 中英双语

- `DIRECTION.md` 和 `CONTRACT.md` 保留英文原文，在文末增加完整的中文专业翻译。
- 代码标识符、字段名、状态名、API 路径和颜色/设计术语保持英文；正文给出中文释义。
- 标题改为中英双语，打开文件即可看出用途。

## 2026-11-16 — 补齐请求/支付状态图

- 新增 `STATE.md`：任务、请求、支付授权、撤销四个 Mermaid 状态图，并写明 `unknown` 保留预留、恢复复用原授权、撤销是准入截止等边界。
- README 顶部和架构图下方加入链接；两份中期报告新增 A.5「请求与支付状态机」并链接 STATE.md。
- 状态名以 `server/engine.js`、`server/adapters.js`、`server/live-merchant.js` 为准；没有虚构 `RECONCILING` 状态。

## 2026-11-16 — post-mandate 真链正常验收

- `.env` 保持 Codes 钱包 active；2026-11-14 的 5017 钱包以注释形式保留（私钥已不存在，不设为 active）。
- 运行 `npm run live:acceptance -- --scenario normal --pay`：任务 `8d345d0c-12d6-4d73-8746-7f751481bf7d`，3/3 资产，0 重复，0 未知，3/3 独立 RPC 核验，花费 0.003 测试 USDC。
- 交易：`0xeee2901f…c76e`、`0x4bfdea9d…8491`、`0xf9bb1f85…cc14`；证据写入 `reports/live-acceptance.json`。
- 未设置 `MANDATE_PRIVATE_KEY`，脚本回退用付款私钥作为 mandate principal；这只证明签名 mandate 代码路径，不证明 principal 与付款人分离。
- 当前余额：付款 19.885、收款 0.115 测试 USDC。

## 2026-11-16 — 提交前脱敏与安全检查

- 新增 `scripts/sanitize-public.js`：读取本机 `.env`，把公开文档、报告和证据文件中的钱包地址、交易哈希、私钥和 API key 替换为占位符；原始文件备份到 `data/sanitize-backup-*`（`data/` 已 gitignore）。
- 新增 `scripts/check-secrets.js`：检查公开文件中是否残留 `.env` 的值、`sk-` key、钱包地址前缀、64/40 位 hex 或缩写 hex；`npm run secrets:check` 可独立运行。
- 新增 `.githooks/pre-commit`、`.githooks/pre-push` 和 `npm run hooks:install`；`prepare` 会在 git 仓库内自动配置 hooks。
- 已执行一次脱敏，涉及 README、MERGE、两份中期报告和 5 个 reports 证据文件；原始值只在本地 `data/` 与备份中。
- 新增 `.env.example` 说明、README 顶部「配置钱包与 API Key」和脱敏说明；公开文档当前保留测试网公开地址/交易哈希，推送公开仓库前可运行 `npm run sanitize` 替换为 `<PAYER_ADDRESS>`、`<PAY_TO_ADDRESS>`、`<TX_HASH_REDACTED>`。
- **当时状态**：测试 **99/99**，`reports/test.log` 已更新；EIP-712 签名 mandate 已合入，但真链重跑尚未执行。随后同日已完成 post-mandate 正常三资产验收，见上方“post-mandate 真链正常验收”；历史条目中的 93/93 是当时记录，保留不改。

## 2026-11-16 — 恢复公开测试网钱包与交易证据

- 按用户要求，把项目 Codes 钱包和 2026-11-14 `5017/` 版本钱包的公开地址、交易哈希、余额和账号名写回 Interim 报告、README、MERGE 和 reports 证据；不包含私钥或 API key。
- 私有完整记录在 `data/private-evidence/wallets.md`（`data/` 已 gitignore）。
- `check-secrets` 允许登记过的公开测试网地址/交易哈希，但仍拦截私钥、API key 和未登记的地址/哈希；推公开仓库前仍可运行 `npm run sanitize`。
- 报告重新编号为 B.1（2026-11-14 5017 钱包）、B.2（Codes 原型钱包）、B.3（更新版验收）；记录总数更新为 11 笔。

## 2026-11-16 — EIP-712 用户签名 AgentMandate

- 新增 `server/mandate.js`：固定 EIP-712 domain，验证 `AgentMandate` 和 `RevokeMandate`，规范化资源列表并校验 Keccak-256 资源哈希。
- 授权签名绑定 principal、agentId、资源、收款人、网络、资产、单次/任务/每日上限、有效期、nonce 和 revocation epoch。
- SQLite mandate registry 增加签名、hash、公开身份、范围、三层上限、有效期和撤销证据；`(principal, nonce)` 唯一。
- 创建任务时验证完整授权范围；每次请求准入时重新检查 hash、有效期、撤销 epoch、资源和金额。签名任务只允许完整控制器，弱策略仅保留给未签名模拟对照。
- Base Sepolia 默认拒绝未签名授权；仅自动测试可显式设置 `allowUnsignedLiveMandates` 复用旧测试夹具。模拟三策略对照继续使用明确标记的本地实验授权。
- task、request 和 payment 均持久化 `mandateHash`、`principal`、`agentId`、`mandateEpoch`，任务导出可追踪同一授权链。
- 新增 mandate 登记/查询/撤销 HTTP API；UI 高级设置支持导入授权或撤销 JSON，并显示“EIP-712 已验证 / 本地实验授权”。
- 新增离线 `mandate:sign`、`mandate:revoke` 命令和示例输入；用户私钥只从本地环境变量读取，不进入服务器 JSON。
- 新增 `MANDATE.md` 与 `test/mandate.test.js`；覆盖有效签名、字段/资源篡改、错误 signer、越权、有效期、测试网强制签名、签名撤销和数据库重启。
- **当时状态**：历史两笔真实测试网任务早于本功能，不作为 signed mandate 的真链证据；合入后的 Base Sepolia 验收在该条目记录时仍待执行。随后同日已完成 post-mandate 正常三资产验收，并执行五类故障首轮（仅撤销完整通过）；24 根小时线负载仍待真链执行。

## 2026-11-16 — 工作台文案与信息密度精简

- 删除流程条的五段解释小字，只保留阶段名称和状态。
- 配置摘要由六项缩为工作负载、场景、策略和预算；Agent 与结算方式收进“高级设置”。
- 删除重复的脚本、数据源、结算和空状态说明；场景说明与预算提示压缩为一行。
- 运行指标删除四条副说明，改为“数据交付 / 付款 / 重复 / 未知”四个直接结果。
- 预算区改为“支出 / 预留 / 可用”；任务元信息只保留场景、策略、任务 ID 和时间。
- 时间线删除重复的事件类型文字，“查看事件明细”缩为“详情”；检查结果去除每项解释段落和零值细分。
- 提高关键标题、表单、按钮、指标和事件文本字号，减少依赖 10–12px 辅助文字。
- 浏览器验收覆盖空状态与完整响应丢失任务；`npm test` 93/93 通过。

## 2026-11-16 — 实验工作台 UI 重构

- 参考成熟交易终端的模块化信息架构，将首屏重排为“配置与运行 + 运行观察”，把“开始实验”固定在配置卡头部，避免主操作落到首屏以下。
- 新增动态实验身份摘要，首屏直接显示工作负载、故障场景、控制策略、结算模式、Agent 模式与预算。
- 将静态四步说明改为五阶段实际状态：请求准入、预算预留、支付结算、数据交付、恢复与对账；明确“结算成功不等于数据已交付”。
- 运行观察新增数据交付、已知付款、重复付款、未知付款四个核心指标；预算改为数据服务费口径，并拆分已记录支出、预算预留、可用额度。
- 将“撤销授权”改为“停止新请求”，明确它是准入截止而不是撤回签名或链上转账；“执行对账”改为“核对账本”。
- 最近任务同时展示故障场景、实际执行状态和控制策略；空状态、任务元信息、数据来源和环境标签改为动态信息。
- 响应式布局新增 1180/980/820/600px 分段适配，窄屏下配置和观察区域纵向排列。
- 验证：`node --check public/app.js` 通过；`npm test` 93/93 通过；使用临时 SQLite 在浏览器运行响应丢失场景，得到 3/3 数据交付、3 笔付款、0 重复、0 未知、支出 0.003/0.005 USDC。

## 2026-11-16 — 建立老师反馈落实主索引

- 新增 `TEACHER_FEEDBACK_IMPLEMENTATION.md`，逐项记录老师反馈、实现状态、机制细节、代码位置、测试/模拟/真链证据及当前边界。
- 定义 T（自动测试）、S（模拟实验）、L（真实测试网）三级证据，避免把不同证据等级混为一谈。
- 在 `README.md` 顶部加入文档入口；后续预算、幂等、撤销、恢复、对账、指标或验收变化应同步更新该主索引。

## 2026-11-16 — P0 补齐

本轮只改代码与可复现记录，不改期中汇报文档。

### P0.1 重复实验与统计层

- 新增 `scripts/lib/statistics.js`：参数校验、均值、样本标准差、95% 正态近似区间、跨重复聚合、CSV 汇总。
- 改造 `scripts/benchmark.js`：
  - `--repeat N`：每个场景/策略重复 N 次；
  - `--fault-rate R`：用 `seed + unit id` 的稳定哈希决定故障位置；
  - `--seed S`：每个重复的故障种子为 `S + index`；
  - `--out NAME`：自定义输出前缀。
- 默认 `npm run benchmark` 行为与结果保持不变；自定义运行写入 `benchmark-repeated.*`，默认运行继续写 `benchmark.*`。
- 已执行并落盘：
  - `npm run benchmark`
  - `npm run benchmark -- --repeat 5 --fault-rate 0.5 --seed 7`
- 结果样例：`lost_response` 场景 baseline 重复扣费均值 1.4、样本标准差 1.14；idempotent/controlled 均为 0。完整数据见 `reports/benchmark-repeated.json` 与 `reports/benchmark-repeated-summary.csv`。
- 口径：默认故障注入仍是固定位置；只有传 `--fault-rate` 才按种子随机化。同一重复内三个策略使用相同故障位置，保证公平对照。

### P0.2 真链故障验收脚本

- 新增 `scripts/live-acceptance.js` 与 `npm run live:acceptance`。
- 支持场景：`normal`、`lost_response`、`timeout_after_payment`、`duplicate`、`concurrent`、`revoke_pending`；支持 `--hours` 24 根小时线负载。
- 自动启动/复用本机商户，执行 `checkTestnet()` 预检，自动恢复未知付款，逐笔做独立 RPC Transfer 核验，并按场景检查支付笔数、重复、超支、未知、恢复、撤销后准入和交付数。
- **目前只做了 dry-run，没有发送付款。** `npm run live:acceptance` 输出预计 6 场景共 0.015 USDC。真正执行后写入 `reports/live-acceptance.json`（小时线为 `live-acceptance-hours.json`）。
- 24 根小时线预计 0.24 测试 USDC。

### P0.3 未知交易发现与商户对账

- `server/chain.js` 新增 `scanTransfers()`：按 payer/payTo 在 200 区块分段内查询 USDC Transfer，超过 `maxChunks` 会拒绝而不是静默截断。
- 新增 `scripts/scan-transfers.js` 与 `npm run scan:transfers`；已在 Base Sepolia 最近 12 个区块实际执行，结果写入 `reports/transfer-scan.json`（0 笔 Transfer；只说明该窗口内没有，不证明不存在其他付款）。
- `server/adapters.js` 新增 `deriveAuthorization()`：不依赖本地授权数据库，用确定性 nonce 重建 payer/nonce。
- `server/engine.js` 的 `reconcileTask()` 改为异步；对 `unknown` 请求探测 `authorizationState`，发现链上结算时记录 `onchain_settlement_discovered` / `chain_reconciliation`，但数据未交付时**不释放预留**。
- `server/live-merchant.js`：
  - `settlements` 表新增 `payer`、`nonce`、`amount_micros`；
  - 新增 `reconcilePending()`：对 pending 行探测链上授权，验证唯一 Transfer 后补写回执并标记 `settled`；缺少 payer/nonce 的行继续 fail-closed；
  - 新增 `POST /reconcile`。
- `server/index.js` 的 live probe 增加 `deriveAuthorization` 兜底。

### 验证与记录

- `npm run test:log`：93/93 通过，日志在 `reports/test.log`。该脚本由 `scripts/run-tests.js` 实现，退出码与测试退出码一致。
- 所有修改/新增 JS 通过 `node --check`。
- 默认 benchmark 重新执行后，报告表格的 72 行数字仍与 `reports/benchmark*.json` 一致。
- 2026-11-16 早前用当前钱包完成的两次真链正常任务记录在 `reports/merged-live-acceptance.json` 与 `reports/merged-live-llm-acceptance.json`，未受本轮代码改动影响。

### 仍未完成

- P0.2 尚未真正花测试 USDC 执行；`reports/live-acceptance.json` 目前不存在。
- 重复实验在未传 `--fault-rate` 时仍是确定性重复，标准差为 0；研究结论应使用带种子的 `--fault-rate` 运行。
- 扫描窗口是显式有界的；空结果不能证明没有未知付款。

### 2026-11-16 — 数据来源文档化（仅文档，无代码改动）

- 新增 `DATA.md`：说明 3 资产是 `server/data.js` 的 mock/合成快照；24 根小时线是 Binance BTCUSDT 1h 的真实历史快照，168 根、窗口 2026-11-07 → 2026-11-13、抓取时间 2026-11-14T06:24:13Z。
- 记录原始 URL、原始 SHA-256 `252dd98d…`、归一化 SHA-256 `b1d24031…`、原始/归一化文件路径和本地校验命令。
- README、MERGE、reports/README、两份中期报告同步链接到 `DATA.md`；报告附录 A.4 增加数据来源表。
- 明确运行时没有实时行情调用；真实 x402 模式仍有真实付款，但数据是同一份固定快照。

### 2026-11-16 — x402 描述修正（仅文档，无代码改动）

- 官方核实：x402 V2（2025-12-11）加入可复用会话与钱包身份，完整 Sign-In-With-X 为后续快跟；Batch Settlement（2026 年 5 月）加入预充值通道、累计凭证、批量结算和退款。
- Batch Settlement 官方文档只覆盖支付授权、验证、领取、结算和退款，不提供任务交付/履约保证。
- 报告修订为 Revision 4：把「x402 只能逐笔」改为「支付层已演进，但任务层仍缺失」，新增支付层/任务层定义、x402 三阶段表和 Sources。
- 代码仍只接入 x402 `exact`；V2 会话和 Batch Settlement 未实现，已在风险中注明。
