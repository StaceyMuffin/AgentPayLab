# 项目内容与实现清单

## English Summary

This document inventories the AgentPay Lab codebase: what each directory and module contains, what each component is responsible for, and how far each feature is actually implemented. It is written for readers of the MSBD5017 course project, a local single-machine prototype that studies how an AI agent pays for per-call data APIs while respecting task budgets, idempotency, revocation, failure recovery and audit requirements. The sections move from the project's scope, through a feature-by-feature status table that records the current evidence or boundary for each item, to the responsibilities of the server, frontend, command scripts, data fixtures, test artefacts and documentation, and close with the work that is not yet finished and therefore must not be claimed in advance. Throughout, the inventory separates what automated tests and local simulation have demonstrated from what has been validated on the Base Sepolia testnet, and it states plainly that the project is not a production wallet, exchange, swap system or live market-data product.

---


本文档回答三个问题：项目目录里有什么、每部分负责什么、当前实际实现到什么程度。运行命令见 [README.md](README.md)，测试矩阵见 [TESTING.md](TESTING.md)，老师反馈落实情况见本地笔记 `local-notes/TEACHER_FEEDBACK_IMPLEMENTATION.md`（未随仓库发布，内容摘要见 [README.md](README.md#本地笔记)）。

## 1. 当前项目定位

AgentPay Lab 是一个本地单机课程实验原型，用于研究 AI Agent 购买按调用计费的数据 API 时的任务预算、幂等、撤销、故障恢复和审计。它同时提供：

- 可重复的本地模拟实验；
- 官方 x402 SDK + Base Sepolia 测试 USDC 的真实测试网路径；
- EIP-712 用户签名 AgentMandate；
- 中文 Web 实验工作台；
- 三策略、六故障场景、两套工作负载；
- 自动化测试、benchmark、真链验收和证据归档。

它不是生产钱包、交易平台、Swap 系统或实时行情产品。

## 2. 已实现功能总表

| 模块 | 已实现内容 | 当前证据 / 边界 |
| --- | --- | --- |
| 任务与状态机 | 创建、异步执行、查询、撤销、对账、恢复、重启中断恢复；任务/请求/支付/授权关联 | 见 `server/engine.js`、[STATE.md](STATE.md)；自动测试覆盖 |
| 预算控制 | 单笔、任务、每日三层限额；SQLite 原子预留；并发下检查 `spent + reserved` | 自动测试与模拟 benchmark 覆盖；真实链只运行完整控制器 |
| 幂等与恢复 | 稳定 logical ID、payment identifier、确定性 EIP-3009 nonce；原签名重放；unknown 保留预留 | 替身集成测试完整；真链已恢复两笔延迟结算 |
| 撤销 | 任务撤销和 principal 签名 `RevokeMandate`；语义为后续请求准入截止 | 模拟/测试完整；真链 `revoke_pending` 场景通过 |
| 用户授权 | EIP-712 `AgentMandate` 绑定 principal、Agent、资源、收款人、网络、资产、有效期、nonce、epoch 和三层限额 | Base Sepolia 强制签名；本地 SQLite registry，不是链上 registry |
| x402 买方 | HTTP 402 报价、范围校验、支付签名持久化、携授权重试、回执与数据校验 | 使用官方 x402 v2 SDK；固定 Base Sepolia exact 模式 |
| x402 商户 | 合成数据付费路由、payment-identifier、payload fingerprint、结算回执缓存、pending 对账 | 自建本地 Express 商户，不是第三方数据服务 |
| 链上核验 | 余额/网络预检、Transfer 唯一匹配、EIP-3009 `authorizationState`、授权交易发现、有界 Transfer 扫描 | `used=false` 不代表从未提交；未知付款不能据此释放 |
| Agent | 确定性脚本规划器；可选百炼 Qwen 工具调用；保留 OpenAI 兼容适配器 | LLM 只能调用受信数据工具，不能改变预算或资产范围 |
| 工作负载 | BTC/ETH/SOL 合成快照；冻结的 168 根 Binance BTCUSDT 小时线，默认购买最后 24 根 | 运行时不请求实时行情；哈希和来源见 [DATA.md](DATA.md) |
| 故障场景 | normal、lost response、timeout after payment、duplicate、concurrent、revoke pending | 本地模拟与测试完整；真链五故障已执行但仅撤销完整通过 |
| 策略对照 | baseline、idempotent、controlled 三臂，共享 API、工作负载、预算与故障计划 | 弱策略只用于本地模拟，不在真链故意花测试币执行不安全行为 |
| 指标 | 重复扣费/金额、预算偏差、超支、完成度、账差、撤销后准入、晚到结算、未知付款、恢复、人工处理代理和实际人工操作 | 费用预算只含数据服务费；gas、模型费和交易本金未单独入账 |
| 统计实验 | 单次确定性矩阵；`repeat + fault-rate + seed`；均值、样本标准差、区间和状态计数 | 当前 5 次重复样例只证明统计层可用，不是最终强统计结论 |
| Web UI | 任务配置、模式/策略/故障选择、预算条、事件时间线、请求/支付、结果、对照、授权导入、撤销/对账/恢复/核验/导出 | 中文、本地运行；非多用户系统 |
| 安全与公开 | `.env` 隔离、文件权限、重定向禁止、输入范围校验、脱敏与 secrets 检查、Git hooks | 公开前仍需执行 `npm run sanitize` |

## 3. 目录与文件职责

### 3.1 核心服务端

| 文件 | 职责 |
| --- | --- |
| `server/engine.js` | 任务状态机、预算事务、三策略、六场景、恢复/撤销/对账、指标与 SQLite 持久化 |
| `server/adapters.js` | 脚本/百炼/OpenAI Agent 适配；x402 买方、确定性 nonce、签名持久化与恢复 |
| `server/live-merchant.js` | Base Sepolia x402 商户、付费数据路由、幂等回放、pending 对账 |
| `server/chain.js` | RPC 客户端、预检、Transfer 核验、授权状态查询和 Transfer 扫描 |
| `server/mandate.js` | EIP-712 mandate / revocation 类型、规范化、验签、资源哈希 |
| `server/index.js` | Express API、输入校验、任务/授权/对照路由、链上证据与导出、静态页面 |
| `server/workloads.js` | 3 资产与小时线工作负载、价格、数据单元和资源路径 |
| `server/data.js` | 合成快照、数据读取与分析摘要 |
| `server/fixture.js` | 冻结行情读取、结构检查、checksum、小时窗口 |
| `server/deterministic-scheme.js` | 为 x402 exact EVM 付款提供确定性 EIP-3009 nonce |

### 3.2 前端

| 文件 | 职责 |
| --- | --- |
| `public/index.html` | 中文实验台页面结构 |
| `public/app.js` | API 调用、任务表单、状态渲染、对照实验、授权/恢复/核验/导出交互 |
| `public/styles.css` | 响应式布局、颜色、组件状态和移动端样式 |
| `public/favicon.svg` | AgentPay Lab 图标 |

设计规范在本地笔记 `local-notes/DESIGN.md`、`local-notes/DIRECTION.md`（未随仓库发布，摘要见 [README.md](README.md#本地笔记)）。

### 3.3 命令脚本

| 文件 / npm 命令 | 职责 |
| --- | --- |
| `scripts/start-lab.js` / `npm start` | 启动任务 API；配置真链时同时启动本地商户 |
| `scripts/benchmark.js` / `npm run benchmark*` | 运行确定性或带种子重复模拟并写 JSON/CSV/summary |
| `scripts/live-preflight.js` / `npm run live:preflight` | 只读检查 facilitator、链、余额和商户报价 |
| `scripts/live-smoke.js` / `npm run live:check` | 配置检查；显式 `--pay` 时执行单笔真实验收 |
| `scripts/live-acceptance.js` / `npm run live:acceptance` | 六场景真实链验收、自动恢复、RPC 核验和报告 |
| `scripts/scan-transfers.js` / `npm run scan:transfers` | 有界区块窗口 Transfer 扫描 |
| `scripts/mandate-cli.js` / `mandate:sign`、`mandate:revoke` | 离线签署 mandate 与撤销 envelope |
| `scripts/setup-testnet.js` / `npm run live:setup` | 仅在明确要求时创建/补齐测试钱包配置 |
| `scripts/run-tests.js` / `npm run test:log` | 运行全部测试并保存原始日志 |
| `scripts/lib/statistics.js` | 重复实验的参数校验和统计汇总 |
| `scripts/sanitize-public.js` / `npm run sanitize` | 公开前替换地址、交易哈希和本机秘密值 |
| `scripts/check-secrets.js` / `npm run secrets:check` | 检查公开文件的潜在秘密或公开标识 |
| `start-lab.command` | macOS 双击启动入口 |

### 3.4 数据、示例与运行状态

| 路径 | 内容 |
| --- | --- |
| `fixtures/btc-usd-1h-week.json` | 归一化的 168 根冻结小时线，带中文说明和 checksum |
| `fixtures/raw-binance-*.json` | 不可变的 Binance 原始数组响应，保留原始哈希 |
| `examples/*.json` | 模拟和 Base Sepolia mandate 输入示例 |
| `data/lab.sqlite` | 本地任务、请求、支付、授权 registry 和实验状态 |
| `data/live-authorizations.sqlite` | 买方已签/已提交/已完成的 x402 授权与原始请求头 |
| `data/live-merchant.sqlite` | 商户 pending/settled、响应体和回执 |
| `data/chain-evidence/*.json` | 单任务独立 RPC 核验证据 |
| `.env` | 本机秘密配置，gitignored，不得提交或写入文档 |
| `.env.example` | 不含秘密的配置模板 |

SQLite 和 `.env` 是本机运行状态，不是应公开的课程材料。JSON 中文说明与不可修改例外见 [JSON_METADATA.md](JSON_METADATA.md)。

### 3.5 测试与实验产物

- `test/*.test.js`：99 项自动化测试，完整矩阵见 [TESTING.md](TESTING.md)。
- `reports/benchmark*`：3 资产、24 小时和重复模拟结果。
- `reports/live-*`、`merged-live-*`：更新版真实链验收及后续对账。
- `reports/real-*`：合并前历史证据，不能冒充当前代码验收。
- `reports/test.log`：最近一次持久化的完整测试输出。
- [reports/README.md](reports/README.md)：每个产物的来源、口径和当前缺项。

### 3.6 文档

| 文档 | 回答的问题 |
| --- | --- |
| [README.md](README.md) | 如何安装、运行、演示，以及项目总入口 |
| [PROJECT_INVENTORY.md](PROJECT_INVENTORY.md) | 项目包含什么、每个模块和目录负责什么 |
| [TESTING.md](TESTING.md) | 99 项测试如何分组、覆盖什么、哪些不是真链证据 |
| [CONTRACT.md](CONTRACT.md) | 代码必须满足的实现契约、API 和字段 |
| [STATE.md](STATE.md) | 任务、请求、支付授权和撤销状态机 |
| [MANDATE.md](MANDATE.md) | EIP-712 授权与撤销的结构、流程和边界 |
| [DATA.md](DATA.md) | 数据来源、时间窗、哈希与可复现性 |
| `local-notes/MERGE.md`（本地笔记，未随仓库发布） | 合并来源、自研/移植边界和口径变化 |
| `local-notes/DEVLOG.md`（本地笔记，未随仓库发布） | 按时间记录代码、实验和文档变化 |
| [JSON_METADATA.md](JSON_METADATA.md) | JSON 中文首字段规则与不可修改例外 |
| `local-notes/TEACHER_FEEDBACK_IMPLEMENTATION.md`（本地笔记，未随仓库发布） | 老师反馈逐项是否实现、代码位置和证据等级 |
| [../Interim_Presentation_Report_CN.md](../Interim_Presentation_Report_CN.md) | 中文中期报告、实验结果和真链附录 |

## 4. 当前未完成或不可提前宣称

- 五类 post-mandate 真链故障已经执行，但只有撤销场景完整通过；九个未使用 pending 授权仍需最终复核。
- 24 根小时线尚未完成真实链验收。
- 没有生产部署、多用户身份、链上 mandate registry、ERC-1271 或 MetaMask/WalletConnect 流程。
- 没有实时行情、Swap 或交易本金管理。
- 模型费、gas 和交易本金没有形成独立 ledger entry。
- 商户是项目自建测试服务；真实链证据不等于第三方付费 API 验收。
- 当前 5 次重复实验样例不足以支撑强统计结论。

以上边界的权威状态以老师反馈落实清单（本地笔记 `local-notes/TEACHER_FEEDBACK_IMPLEMENTATION.md`，未随仓库发布）的”尚未完成”部分为准。
