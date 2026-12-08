# 老师反馈落实与证据清单（持续维护文档）

> 2026-12-04 核查更新。以下较早章节保留历史口径，当前落实情况以本段和父目录 final-presentation 中的验收记录为准。
>
> 已新增 v2 分层签名授权、跨任务预算候补与父级撤销、授权链审计、机器可读回执 schema、独立签发样例和离线验证器。152 项自动测试全部通过。5 轮分层实验、3 条延迟结算分支和 S1–S10 的三轮策略对照（90 个任务）已执行。历史九笔未决授权只读核查确认为过期未用。实际浏览器视觉验收以及新增分层功能的真链验收仍待完成。详细技术定义见 MANDATE.md、DELIVERY_RECEIPT.md 和 DEVLOG.md。


> 维护状态：持续更新  
> 首次整理：2026-11-16  
> 最近更新：2026-12-01（本地付款终态、交付证据和并发预算）
> 反馈来源：[项目提案反馈（中文翻译）](../Feedback_10_Translation.md)；如有歧义，以英文原件为准。

本地新增付款自动对账、双证据交付、动态并发预算和请求审计。四个新故障场景已加入实验入口与脚本。正式对照实验及本版本 Base Sepolia 支付验收待执行。

## 1. 文档目的

本文档把老师对项目的反馈逐项映射到当前实现，回答四个问题：

1. 老师具体要求解决什么问题；
2. 项目已经实现了什么机制；
3. 哪些代码、测试和实验结果可以作为证据；
4. 哪些部分仍然只是代码能力、模拟证据或待完成的真链验收。

本文档是反馈落实情况的主索引。代码能力变化、测试数量变化、实验报告重跑或真链证据新增时，应同步更新本文档和末尾变更记录。

项目全部模块、文件与当前功能边界见 [PROJECT_INVENTORY.md](PROJECT_INVENTORY.md)；99 项测试的分组、覆盖能力和证据等级见 [TESTING.md](TESTING.md)。本文件只负责把这些实现和证据映射回老师的具体反馈。

## 2. 状态与证据口径

### 2.1 实现状态

| 状态 | 含义 |
| --- | --- |
| 已实现 | 当前合并代码中存在完整、可运行的实现，并有自动测试或实验结果支持 |
| 部分实现 | 核心机制已存在，但覆盖范围、费用口径、身份模型或外部验收仍不完整 |
| 待完成 | 当前只有计划、脚本或说明，尚无所需的最终证据 |

### 2.2 证据等级

| 等级 | 含义 |
| --- | --- |
| T：自动测试 | 本地测试验证状态机、HTTP、x402 集成或统计不变量；facilitator 可以是测试替身 |
| S：模拟实验 | 使用本地模拟商户和确定性故障，适合策略对照，不代表访问了区块链 |
| L：真实测试网 | 使用官方 x402 SDK、Base Sepolia 测试 USDC 和 facilitator，并保存交易与 RPC 核验证据 |

不同等级不能混用。模拟结果不能描述成链上统计；使用测试替身的集成测试不能描述成真实 facilitator 验收。

## 3. 总体落实情况

| 老师反馈项 | 状态 | 当前结论 |
| --- | --- | --- |
| 聚焦“购买市场数据并产出分析结果” | 已实现 | 形成 3 资产快照与 24 小时 K 线两类固定工作负载 |
| 明确服务费、交易本金和网络费口径 | 本地后端已实现 | 服务费进入 USDC 预算，模型用量和费率估算另记，核验后的链上费用按 wei 另记。交易本金不适用 |
| 可操作地定义受限、可审计、可撤销 | 已实现（T/S/L，故障 L 部分通过） | EIP-712 mandate、三层限额、原子预留、逐层审计和签名撤销均已实现；正常路径和撤销场景已通过真链验收，其他故障场景已执行但尚未全部通过 |
| 识别 principal、agent、payer、signer 和服务端确认 | 已实现（T），待补 L | principal 通过 EIP-712 绑定 Agent/范围/限额；x402 路径另行记录 payer、支付签名摘要、回执和 Transfer |
| 请求 ID 与状态机连接预留、结算、确认和释放 | 已实现 | task、logical request、payment、nonce、reservation 和 result 已关联；状态图见 [STATE.md](STATE.md) 和报告 A.5 |
| 覆盖五类故障 | 已实现（T/S），部分完成（L） | 五类故障已在真链触发；撤销通过，超时/并发各恢复一笔延迟结算，其余未决授权仍需失效后复核，不能宣称五类全部通过 |
| 支付账本与任务结果对账 | 已实现 | 模拟双账本、未知付款、授权探测、Transfer 核验和商户 pending 对账已实现 |
| 建立公平的 payment-per-call 基线 | 已实现 | baseline、idempotent、controlled 三臂使用相同工作负载和故障计划 |
| 报告老师指定的核心指标 | 已实现 | 重复扣费、带符号预算偏差、超支、完成度、撤销前后支付、预计人工处理与实际人工操作均已分别输出 |
| 正常/故障、撤销前/后分开报告 | 已实现 | 场景、admission sequence、settlement sequence 和 late settlement 分开记录 |
| 可复现支撑材料 | 已实现（T/S），部分完成（L） | 状态图见 [STATE.md](STATE.md) 与报告 A.5；正常路径、故障首轮和后续对账分别保存在 `live-acceptance.json`、`live-acceptance-faults.json`、`live-acceptance-faults-reconciliation.json` |

## 4. 逐项实现细节

### 4.1 聚焦付费市场数据分析任务

**老师反馈**

中心研究问题应围绕“购买市场数据并产出一份分析结果”，避免把 swap、钱包权限、部署和用户试用同时混入核心实验。

**已实现内容**

- 默认工作负载购买 BTC、ETH、SOL 三份固定合成快照，每份 1,000 micro-USDC；
- 小时工作负载读取冻结的 Binance BTCUSDT 1h 快照，选择最后 24 根 K 线，每根 10,000 micro-USDC；
- 脚本规划器使用受信 `get_market_data` 工具获取数据并生成汇总结果；
- 可选百炼 Qwen 模式只能调用同一个受信工具，不能修改资产范围或任务预算；
- 当前核心实现不包含 swap，避免把交易本金和市场风险混入服务费用实验。

**实现位置**

- `server/workloads.js`：工作负载、服务端定价和资源路径；
- `server/fixture.js`、`server/data.js`：冻结行情与合成数据；
- `server/adapters.js`：脚本/LLM 接入与受信工具边界；
- `server/engine.js`：任务执行和结果归集；
- `public/`：中文任务配置、状态和结果界面。

**证据**

- T：`test/workload.test.js` 验证快照校验和、24 根 K 线身份与价格；
- T：`test/engine.test.js` 验证正常任务、LLM 白名单和预算边界；
- S：`reports/benchmark*.json/csv` 保存 3 资产与 24 小时工作负载结果；
- L：`reports/merged-live-acceptance.json` 和 `reports/merged-live-llm-acceptance.json` 保存更新版正常路径真实任务；`reports/live-acceptance.json` 保存 post-mandate 正常路径；`reports/live-acceptance-faults*.json` 保存五类故障首轮与后续链上对账。

### 4.1.1 请求与支付状态图

- 完整状态图：[STATE.md](STATE.md)，包括任务、请求、支付授权和撤销四张 Mermaid 图；
- 报告位置：两份中期报告 **A.5 请求与支付状态机**；
- 状态名与 `server/engine.js`、`server/adapters.js`、`server/live-merchant.js` 一致；
- 关键边界：`unknown` 保留预算预留、不重签；恢复复用原授权；撤销是准入截止点。

### 4.2 明确费用与预算边界

**老师反馈**

服务费、交易本金和网络费需要分开处理；必须明确哪些费用计入任务预算，哪些只作记录。

**已实现内容**

- 所有业务金额使用整数 micro-USDC，避免浮点误差；
- 任务预算只覆盖数据 API 服务费；
- 3 资产负载每次 0.001 USDC，小时负载每次 0.01 USDC；
- 模型调用费、网络 gas 和交易本金明确不计入任务预算，界面和 README 不把未测量费用报告为 0；
- 支付记录保存实际服务费金额，真实路径另保存交易哈希和网络。
- 工作台把预算明确标为“数据服务费预算”，并把已记录支出、预算预留和可用额度分栏展示，避免把预算上限、实际付款和预留金额混为一谈。

**当前边界**

- 本地后端已按模型调用、链上结算交易写入独立费用记录，可从任务费用 API 与 JSON 导出查询；
- 模型金额仅为配置费率下的估算，缺少用量或费率时标为未测量。链上费用在核验该笔已结算付款后采集；
- 当前没有 swap，因此没有交易本金；
- `latencyMs` 是本机任务时长，不代表链上确认性能。

**本地实现与验证（2026-11-18）**

| 账目 | 后端记录 |
| --- | --- |
| 数据 API 服务费 | 沿用原 micro-USDC 预算、支出与预留，标注模拟结算 |
| 模型调用 | 逐轮记录 Qwen 或 OpenAI 的返回用量、调用状态和模型。配置费率后按币种估算金额，缺少用量或适用费率时保留为空 |
| 链上 gas | 核验 Base Sepolia 付款时，按交易哈希记录回执中的 L2 执行费、L1 数据费及交易发起地址，单位为 wei。同一任务重复核验同笔交易只计一条 |
| 交易本金 | 本实验不涉及代币兑换，标为不适用 |

本地查询入口为 `GET /api/tasks/:id/fees`，任务 JSON 导出新增 `fees`。模型费与 gas 不计入数据服务费预算。新增测试覆盖费用持久化、缺失用量和重复核验。历史 Base Sepolia 回执的 L2 执行费和 L1 数据费已通过只读 RPC 核对。

**实现位置与证据**

- `server/engine.js`：整数预算、支出、预留和服务费指标；
- `server/workloads.js`：服务端固定定价；
- `README.md`“金额与可靠性定义”：费用口径；
- T：`test/http.test.js`、`test/workload.test.js` 验证价格和限额不能由客户端绕过。

### 4.3 受限授权：三层限额与原子预算预留

**老师反馈**

“受限支付”必须有可操作定义，并能在并发调用下阻止超支。

**已实现内容**

- 用户可离线签署 EIP-712 `AgentMandate`，固定 domain 为 `AgentPay Lab / 1 / chainId 84532`；
- 签名内容绑定 principal、agentId、资源哈希、收款人、网络、资产、有效期、nonce 和 revocation epoch；
- 单笔上限 `perTxCapMicros`；
- 单任务预算 `budgetMicros`；
- 同一 `mandateId` 跨任务累计的每日上限 `dailyCapMicros`；
- Base Sepolia 任务强制要求已验证的签名 mandate；未签名 `local-default` 只允许本地模拟对照；
- 创建任务时检查 Agent、资源、收款人、网络、资产和上限，每次请求准入时再次检查有效期、撤销与资源/金额；
- 签名 mandate 只允许完整任务控制器执行；baseline/idempotent 仅用于未签名模拟对照，不能借实验策略绕过授权；
- 完整控制器在 SQLite `BEGIN IMMEDIATE` 事务中检查：

  ```text
  spent + reserved + price <= task budget
  daily committed + price <= daily cap
  price <= per-transaction cap
  ```

- 通过检查后先增加 `reserved`，再允许支付；
- 并发预算不足时，超出部分在签名前被拒绝，不伪造任务完成。

**实现位置与证据**

- `server/mandate.js`：EIP-712 类型、资源哈希、授权与撤销验证；
- `server/engine.js`：mandate registry、任务绑定、`dailyCommitted()` 和请求准入事务；
- `scripts/mandate-cli.js`：独立 principal 私钥的离线签名与撤销工具；
- `MANDATE.md`：字段、API、操作流程和边界；
- T：`test/mandate.test.js` 验证签名、篡改、越权、有效期、撤销和重启；
- T：`test/engine.test.js` 的并发原子预留测试；
- T：`test/workload.test.js` 的单笔限额、日限额和小时并发测试；
- S：24 小时并发场景中，controlled 在 0.12 USDC 预算下完成 12/24、超支为 0；两个弱策略完成 24/24 但各超支 0.12 USDC。

### 4.4 可审计性：任务、请求、付款和结果关联

**老师反馈**

需要可追踪请求 ID 和状态机，把预算预留、结算、响应确认、释放以及最终任务结果连接起来。

**已实现内容**

- 每个任务有 task ID；
- 签名任务、请求和付款均保存相同的 `mandateHash`、`principal`、`agentId` 和 `mandateEpoch`；
- 每个数据单元有稳定 logical request ID；
- 每笔支付有 payment ID；
- 真实 EVM 授权使用绑定 task/payment 的确定性 nonce；
- 请求记录包含尝试次数、金额、预留、准入序号、状态和数据；
- 支付记录包含逻辑请求、金额、结算时间、交易哈希、准入和结算序号；
- 事件时间线记录准入、预留、签名摘要、提交、结算、恢复、撤销和对账；
- principal 私钥不会进入服务器；mandate 签名保存在本机 registry，但不会进入任务事件或前端公开状态；x402 可复用支付签名也不会进入公开状态或日志；
- 任务可导出 JSON，指标可导出 CSV。

**实现位置与证据**

- `server/engine.js`：SQLite 表、状态机、事件和指标；
- `server/adapters.js`：授权绑定、签名持久化与公开事件；
- `server/index.js`：查询、导出和操作 API；
- `CONTRACT.md`：数据结构和可靠性契约；
- T：`test/http.test.js` 验证导出、证据陈旧检测和敏感操作来源保护；
- T：`test/engine.test.js` 验证重启后的任务、付款和未知预留。

### 4.5 响应丢失、超时和未知付款

**老师反馈**

必须回答：支付成功后响应丢失是否再次付款，预算预留何时释放，未知结果如何处理。

**已实现内容**

- 把“付款已发生”和“数据已交付”建模为两个不同事实；
- 真实故障只在 HTTP 结算响应已返回、买方接受回执和数据之前丢弃响应；
- 未确认结果进入 unknown，而不是当成未付款；
- unknown 请求继续占用原预算预留；
- 每个请求最多自动恢复一次；之后可显式手动恢复；
- 恢复只复用原 payment ID、nonce、签名、准入和预算预留；
- 找不到原授权时保持 unknown，不生成新签名；
- 只有明确证明请求未提交，才释放预留。

**实现位置与证据**

- `server/adapters.js`：授权先保存后发送、一次性故障标记和原签名重放；
- `server/engine.js`：unknown、自动恢复、手动恢复和预留规则；
- `server/live-merchant.js`：相同授权返回缓存结果，不再次结算；
- T：`test/adapters.test.js` 验证丢失/超时故障跨重启只注入一次；
- T：`test/engine.test.js` 验证自动恢复次数、缺失授权和重启行为；
- T：`test/x402-flow.test.js` 验证相同 x402 授权只结算一次；
- S：baseline 在丢失和超时场景出现重复付款，idempotent/controlled 为 0。

### 4.5.1 待确认付款的自动终态判定（本地已实现）

服务每 15 秒调度一次只读对账，从持久化的 EIP-3009 原授权读取付款人、收款人、金额、nonce 和 `validBefore`。使用最近最终确认区块进行核验，查找迟到交易默认最多回扫 2,000 个区块。

| 取得的证据 | 处理 |
| --- | --- |
| 找到最终确认的原 nonce 使用交易，且同一回执中的 USDC Transfer 与原付款相符 | 幂等记账，将预留转为已支出。另记数据交付状态，必要时使用原授权取回数据 |
| 已最终确认的区块时间超过原付款签名有效期，同一区块的原 nonce 仍未使用，且付款绑定完整 | 在同一数据库事务中置为「过期未付」、释放原预留并保存证据 |
| 授权仍有效，或 RPC 不可用、证明不足、证据冲突 | 继续保持待确认并保留预留，由定时任务复核 |

预算释放后，等待预算的请求重新检查任务预算、签名授权有效期、单笔和日累计限额，再决定是否准入。本地测试覆盖未到期、区块变化、到期未付、重复对账及候补请求恢复。缺少原授权或历史交易超出扫描窗口时仍需核查。

### 4.5.2 教师对中期汇报的交付与审计要求

- 双证据交付要求返回数据和受信商户签名收据。买方核对付款 ID、交易、资源和数据摘要，缺一项即保留交付争议。[收据格式](DELIVERY_RECEIPT.md)
- 「请求审计」显示付款、预留、返回数据、商户收据、数据绑定以及最终确认的对账凭证。实验对照沿用相同请求记录。
- 网络断开、部分数据、无效收据和异常并发重试已加入模拟实验配置。新增场景暂无实验结果。

### 4.6 撤销语义：新请求准入截止点

**老师反馈**

必须明确撤销如何影响 pending 请求，并把撤销前后的支付分开报告。

**已实现内容**

- 任务停止和 mandate 撤销都定义为受信执行器的“新请求准入截止点”；
- mandate 撤销由 principal 签署 `RevokeMandate`，绑定原 mandate ID、principal、nonce、递增 epoch 和撤销时间；
- 撤销后禁止新的请求进入支付流程；
- 撤销前已经获准并预留预算的请求允许完成；
- 撤销前已结算但数据未交付的请求允许使用原授权恢复；
- 撤销不是撤回已经转账的 USDC；当前是本地 registry 验证的签名撤销，不是链上撤销合约；
- 通过 `admittedSequence`、`settlementSequence`、`postRevokeAdmissions` 和 `lateSettlements` 分开报告撤销前后行为。
- 工作台操作文案由“撤销授权”改为“停止新请求”，并提示已获准或已提交的付款仍可能完成，避免把准入截止误解为链上撤回。

**实现位置与证据**

- `server/engine.js`：`revokeTask()`、`revokeMandate()`、准入检查和序号指标；
- `server/index.js`：任务停止与 mandate 撤销 API；
- T：`test/mandate.test.js` 验证 principal 签名撤销、伪造拒绝、持久化和撤销后任务拒绝；
- T：`test/engine.test.js` 验证撤销幂等、阻止新准入和已准入请求完成；
- T：`test/x402-flow.test.js` 验证真实 HTTP 支付边界下的相同规则；
- S：24 小时撤销场景中，controlled 只完成撤销前准入的 5/24，撤销后新准入为 0；弱策略有 19 次撤销后准入。

### 4.7 故障用例覆盖

**老师反馈**

故障实验至少覆盖响应丢失、支付后超时、重复提交、并发调用和待处理期间撤销。

**当前场景**

| 场景 | 老师要求 | 当前实现 | T | S | L（合并版） |
| --- | --- | --- | --- | --- | --- |
| `normal` | 正常对照 | 已实现 | 是 | 是 | 是 |
| `lost_response` | 响应丢失 | 已实现 | 是 | 是 | 已执行，未通过：0 结算、3 pending |
| `timeout_after_payment` | 支付后超时 | 已实现 | 是 | 是 | 已执行，部分：1 笔延迟结算并恢复、2 pending |
| `duplicate` | 重复提交 | 已实现 | 是 | 是 | 已执行，未通过：0 结算、3 pending |
| `concurrent` | 并发调用 | 已实现 | 是 | 是 | 已执行，部分：1 笔延迟结算并恢复、1 pending、1 阻止 |
| `revoke_pending` | pending 期间撤销 | 已实现 | 是 | 是 | 通过：1 笔撤销前结算、2 阻止、0 撤销后准入 |

`scripts/live-acceptance.js` 已实现六场景编排。post-mandate 正常路径用 `--pay` 生成 `reports/live-acceptance.json`（3/3，0.003 USDC）。随后五类故障也已执行：首轮报告有 11 个 unknown；逐笔 nonce 核验发现超时与并发各一笔延迟上链，只复用原授权恢复；撤销场景直接通过。三笔 Transfer 共 0.003 测试 USDC，0 重复、0 超支。其余九个 `used=false` 授权继续 pending，不能把“未使用”提前等同于“从未提交”。因此当前可以声称“故障真链已触发、撤销通过、两笔延迟结算安全恢复”，不能声称“更新版六场景全部通过”。证据见 `reports/live-acceptance-faults.json` 与 `reports/live-acceptance-faults-reconciliation.json`。

### 4.8 支付账本、任务结果和链上证据对账

**老师反馈**

支付账本与任务结果之间的对账应成为可靠性证据。

**已实现内容**

- 模拟模式把控制器记账和独立模拟商户付款表分开；
- 模拟模式下，`ledgerDifferenceMicros` 显示独立模拟商户结算额与客户端记账的差异；真实模式只覆盖本地已知回执，不能把零差额解释为不存在未知付款；
- 重复付款按 logical request 计算，而不是只看任务最终是否成功；
- 真实模式持久化买方授权、商户 settlement 和任务本地回执；
- 对已知交易执行独立 RPC receipt 与唯一 USDC Transfer 核验；
- 对 unknown 请求读取 EIP-3009 `authorizationState`，并有界查找 `AuthorizationUsed`；
- 商户 `pending` 行可使用 payer/nonce 探测链上结算，验证 Transfer 后补写回执；
- 结算已知但数据尚未交付时仍不释放预留。

**实现位置与证据**

- `server/chain.js`：预检、授权探测、Transfer 核验和有界扫描；
- `server/live-merchant.js`：独立商户账本、fingerprint 和 `reconcilePending()`；
- `server/engine.js`：应用对账和未知结算发现；
- T：`test/chain.test.js`、`test/reconciliation.test.js`；
- L：`reports/merged-live-acceptance.json` 和 `reports/merged-live-llm-acceptance.json` 中各有一笔唯一 Transfer 核验证据。

**证据边界**

- `used=false` 不证明付款从未提交；facilitator 可能仍在处理；
- 有界 Transfer 扫描的空结果不能证明其他区块没有付款；
- 核验已知交易不等于自动发现所有未知交易；
- 尚未覆盖所有链重组和崩溃窗口。

### 4.9 公平基线与三臂消融

**老师反馈**

需要一个简单 payment-per-call 基线，并使用相同 API、任务序列、预算和故障条件。完成任务更少本身不能证明预算控制更好。

**已实现内容**

| 策略 | 业务幂等 | 任务预算 | 撤销准入 | 用途 |
| --- | --- | --- | --- | --- |
| `baseline` | 否 | 否 | 否 | payment-per-call 基线 |
| `idempotent` | 是 | 否 | 否 | 单独测量幂等的作用 |
| `controlled` | 是 | 是 | 是 | 完整控制器 |

- 三种策略使用相同的数据单元、价格、任务顺序和故障计划；
- `--fault-rate` 与 `--seed` 使用 unit ID 的稳定哈希决定故障位置；
- 同一重复内三种策略看到相同的故障位置；
- 报告同时展示完成率、重复付款和超支，不用“完成更少”替代预算证据；
- 真实链只允许 controlled，避免为了对照故意发送已知不安全的弱策略付款。

**基线授权范围与实验边界**

- 三臂只允许访问同一个任务声明的数据 API 和数据单元；超出 `input.units` 的请求统一以 `ASSET_NOT_ALLOWED` 拒绝；
- `baseline` 的授权仅指本地实验配置允许的 API、数据单元和模拟付款，不代表用户签署了链上授权；它不执行任务总预算和撤销后的新准入控制，这正是消融变量；
- EIP-712 mandate 绑定 agent、payee、resource list、network、asset、per-call/task/daily caps、有效期和撤销 epoch，并且只允许 `controlled`；
- 因此三臂公平比较属于 **S（可重复模拟）**。真实链 **L** 只验证完整控制器，不用真实测试币人为重演已知不安全的弱策略。

**证据**

- `server/engine.js`：三策略执行和 `runComparison()`；
- `scripts/benchmark.js`：场景矩阵与重复实验；
- `scripts/lib/statistics.js`：均值、样本标准差和 95% 正态近似区间；
- T：`test/fault-rate.test.js`、`test/statistics.test.js`；
- S：`reports/benchmark-repeated-summary.csv` 中，5 次样例的 lost response baseline 平均重复付款 1.4 笔、样本标准差 1.14；idempotent 和 controlled 均为 0。

### 4.10 指标、预计人工处理与实际人工操作

**老师反馈**

核心指标应包括重复扣费次数与金额、预算偏差、超支、任务完成情况和人工介入；延迟和费用是次要指标。

**已实现指标**

| 指标 | 定义 |
| --- | --- |
| `paymentCount` | 已记录结算笔数 |
| `duplicatePayments` | 同一 logical request 超出第一笔的付款数 |
| `duplicateMicros` | 重复付款金额 |
| `budgetDeviationMicros` | `已记录结算额 - 初始 task budget`；带符号，负数表示未用预算，正数表示超支 |
| `overspendMicros` | `max(已记录结算额 - task budget, 0)`；真实模式仅覆盖本地已知回执 |
| `ledgerDifferenceMicros` | 已记录结算额减客户端记录支出；只有模拟模式具有独立商户账本口径 |
| `completedUnits / totalUnits` | 已交付数据单元与目标单元 |
| `completionRate` | 数据覆盖率，不代表分析质量 |
| `blockedRequests` | 被预算或撤销控制拒绝的请求 |
| `postRevokeAdmissions` | 撤销后新准入数 |
| `lateSettlements` | 撤销后客户端记录到的结算回执数 |
| `unknownPayments` | 结果仍未知的付款请求数 |
| `recoveryAttempts / recoverySuccesses` | 原授权恢复次数与成功次数 |
| `estimatedHumanInterventions` | 根据重复、已付未交付、未决或无视撤销推导的预计需人工处理请求数；不是实际人工操作记录 |
| `actualManualActions` | 用户明确触发 reconcile 或 manual recovery 的实际操作次数 |
| `humanInterventions / manualInterventions` | 兼容既有报告的旧字段，分别映射到上述两个新字段 |
| `latencyMs` | 本机任务墙钟时间，不是链上性能 |

预计人工处理按受影响的 logical request 去重，并通过 `humanInterventionBreakdown` 分类。用户主动撤销和正常的预算拒绝不算人工异常处理。`budgetDeviationMicros` 是相对初始预算的偏差，`overspendMicros` 只保留偏差的正值，`ledgerDifferenceMicros` 则是两个账本之间的记账差额；三者不能互相替代。

**实现位置与证据**

- `server/engine.js`：指标计算；
- `scripts/benchmark.js`：JSON/CSV 输出；
- T：`test/workload.test.js` 验证预计人工处理分类，并确认实际人工操作字段独立计数；
- S：`reports/benchmark*.json/csv` 和重复实验 summary。

## 5. 当前可复现结论

以下结论有当前模拟结果和自动测试支持：

1. 正常条件下三种策略均可完成任务；控制器优势主要在故障、并发和撤销时出现。
2. payment-identifier/业务幂等能够消除相同逻辑请求的重复付款，但不能单独保证任务总预算或撤销。
3. 原子预算预留能够阻止并发超支；预算不足时，正确结果是明确的部分完成，而不是超支后完成全部请求。
4. 撤销作为准入截止点可以阻止撤销后的新请求，同时允许撤销前已经获准的请求完成。
5. 未知付款不能被当成未付款；安全恢复必须复用原授权并继续占用预算预留。
6. 任务成功状态不足以证明支付可靠；必须同时查看重复付款、账差、超支、完成率和撤销后行为。

## 6. 尚未完成、不得提前宣称的内容

- 合并版六类场景已经在 Base Sepolia 付费执行，但尚未全部通过；九个未使用 pending 授权需在失效后复核；
- 新版自动终态判定和双证据交付已通过本地验证。历史待确认付款的链上复核，以及新故障场景的正式实验和新版真链验收待执行；
- 24 小时工作负载尚未执行真链验收；
- Qwen 真链路径目前只验收了正常单资产任务；
- EIP-712 mandate 合入后已完成正常三资产与撤销场景验收；丢响应、超时、重复、并发已执行但尚未形成全部通过的最终结果；
- mandate registry 与撤销状态仍保存在本机 SQLite，尚无链上 registry、ERC-1271 或多设备同步；
- 当前通过离线 CLI 签名，尚无 MetaMask / WalletConnect 用户交互；
- 模型实际出账金额尚未接入。缺少回执或费用字段的网络费，以及失败交易产生的费用，未形成完整费用覆盖；
- 当前是本地单机课程原型，不是公开部署、多用户或生产系统；
- 当前研究使用合成或冻结行情，不是实时行情性能实验；
- 5 次种子化重复样例只证明统计层可用，不足以形成强统计结论。

## 7. 更新规则

出现以下变化时必须更新本文档：

1. **代码机制变化**：修改预算、幂等、撤销、恢复、对账或指标定义；
2. **测试变化**：测试总数变化，或某项反馈获得新的回归测试；
3. **实验变化**：重跑 benchmark，修改样本数、fault rate、seed 或工作负载；
4. **真实证据变化**：新增真链验收、交易、Transfer 核验或 live acceptance 报告；
5. **口径变化**：费用范围、撤销语义、人工干预或完成率定义变化；
6. **范围变化**：实现 signed mandate、费用分类、部署、用户试用或其他 proposal 交付项。

每次更新至少完成：

- 修改“最近更新”日期；
- 修改对应反馈项的状态、实现细节和证据等级；
- 检查“尚未完成”是否仍成立；
- 在下方增加一条变更记录；
- 若影响运行或实验结果，同时更新 `README.md`、`DEVLOG.md` 和 `reports/README.md`。

## 8. 变更记录

### 2026-11-18 — 本地增加后端费用分账

- 实现逐轮模型用量记录、按币种的可选费率估算和按交易哈希的 Base Sepolia gas 记录。服务费预算独立沿用原口径。
- 102 项自动测试通过。已只读核对一笔历史 Base Sepolia 成功回执的 L2 执行费和 L1 数据费。
- 补充待确认付款的终态判定方案，将原授权已结算、到期未付和证据不足三种情况分别处理。

### 2026-11-16 — 五类故障真链首轮验收与后续对账

- 五类故障按统一三资产 API、任务预算和签名 mandate 在 Base Sepolia 实际触发；计划上限 0.012 测试 USDC，实际确认 3 笔、0.003；
- 撤销场景通过；超时和并发各有一笔在首轮结束后确认上链并用原授权恢复；其余九个授权继续 fail-closed；
- 新增原始报告与独立对账记录，明确区分运行时观察和事后链上事实；
- 更新 L 级证据状态，但不把“完成任务更少”或“used=false”误写成预算控制成功。

### 2026-11-16 — 文档时间线与当前状态校正

- 明确更新版先完成两笔 pre-mandate 正常任务，随后完成 post-mandate 三资产正常验收；
- 将当前待办统一为丢响应、超时、重复、并发、撤销五类故障及 24 根小时线负载的 post-mandate 真链验收；
- 旧 DEVLOG 结论标注为“当时状态”，不删除历史记录；
- 修复本文件到同目录反馈翻译的相对链接，并完成相关 Markdown 本地链接检查。

### 2026-11-16 — 评估指标与基线授权边界补强

- 新增带符号的 `budgetDeviationMicros = settledMicros - initial task budget`，并明确它与正值超支 `overspendMicros`、账本差额 `ledgerDifferenceMicros` 的区别；
- 将异常影响代理指标命名为 `estimatedHumanInterventions`，将用户明确触发的对账/恢复操作命名为 `actualManualActions`；旧字段保留为兼容别名；
- UI、逐次 CSV/JSON、重复实验 summary 和中英文报告同步采用新口径；
- 明确 baseline/idempotent 的授权范围只是本地模拟中的相同 API 与数据单元，EIP-712 签名和真链付款只允许 controlled；
- 重跑 3 资产、24 小时和 5 次带种子 benchmark；自动测试 99/99 通过。

### 2026-11-16 — EIP-712 用户签名 AgentMandate

- 新增 `server/mandate.js`，实现 `AgentMandate` 与 `RevokeMandate` EIP-712 验证；principal 与 Agent、资源、收款人、网络、资产、三层限额、有效期、nonce 和撤销 epoch 建立密码学绑定；
- Base Sepolia 强制使用已验证 mandate；模拟三策略对照保留明确标记的本地未签名授权；
- 创建任务和每次付款准入均检查 mandate；签名任务拒绝弱实验策略，不能借 baseline/idempotent 绕过授权；
- task/request/payment 持久化 mandate hash、principal、agentId 和 epoch；新增授权登记、查询与签名撤销 API；
- 新增离线签名/撤销 CLI、UI JSON 导入、`MANDATE.md` 和 6 项授权测试；自动测试增至 99 项；
- 证据等级目前为 T/S。历史两笔真链任务发生在本功能合入之前，不能作为签名 mandate 的 L 级证据。

### 2026-11-16 — 工作台语义与可观测性调整

- 首屏增加请求准入、预算预留、支付结算、数据交付、恢复与对账五阶段状态，支付结算与数据交付不再合并表达；
- 增加数据交付、已知付款、重复付款和未知付款四个核心指标，并把预算拆为支出、预留、可用额度；
- 将“撤销授权”改为“停止新请求”，与当前准入截止式撤销机制保持一致；
- 最近任务同时显示故障场景、实际状态和控制策略，不再用场景名称代替执行结果；
- 用临时数据库完成浏览器验收：响应丢失 + 完整控制器获得 3/3 数据、3 笔付款、0 重复、0 未知，支出 0.003/0.005 USDC；该记录是本地模拟验收（S），不是新增长期实验报告或真链证据。

### 2026-11-16 — 首次建立

- 按老师反馈逐项建立实现、代码、测试、实验和真链证据映射；
- 明确 T/S/L 三级证据，防止把测试替身、模拟实验和真实链上验收混为一谈；
- 记录当前部分实现项：费用分类、principal attribution 和合并版真链故障验收；
- 记录首次整理时的自动测试结果：93/93 通过（现已增至 99/99）。
