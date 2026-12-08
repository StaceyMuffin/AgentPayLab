# 自动化测试与验收说明

## English Summary

This document describes the automated test suite and acceptance procedure for AgentPay Lab, the MSBD5017 course project in which AI agents make controlled, budgeted, signed micropayments for paid API calls. It explains how to run the tests (`npm test`, `npm run test:log`) and states the boundary of the offline suite: it uses fixed data and test doubles, so it never contacts a real facilitator, Base Sepolia, a live LLM, or moves test USDC; genuine network verification is run separately through the `live:*` scripts and cited from `reports/live-*.json`. The local run of 2026-12-04 passes 152/152 tests, including the newly added layering of signed delegation, cross-task shared budgets, parent revocation of in-flight payments, restart, HTTP import, and independent receipt interoperability, while the original 99-test breakdown by file and coverage area is retained in the sections below. A table then maps the key invariants — no duplicate settlement for one logical request, budgets that hold under concurrency, `unknown` never treated as unpaid, recovery that reuses the original authorization, and chain evidence that must uniquely match chain, token, payer, payTo, amount and Transfer — to the tests that enforce them. Finally, the document separates three evidence levels (automated tests, simulated experiments, and live testnet runs) that must not be conflated, records the current live acceptance status, and lists the maintenance rules that require this file and the README to be updated alongside any change in test counts, payment semantics, workloads, or evidence level.

---

2026-12-04 本地版本通过 **152/152 项自动化测试**。本次新增分层签名委托、跨任务共享预算、父级撤销在途付款、重启、HTTP 导入与独立回执互操作测试。原版 99 项分组保留在下文。当前原始日志位于父目录final-presentation/feedback-acceptance-2026-12-04/tests.log。

可执行 npm run feedback:check 生成本轮模拟验收。历史真链报告按原提交与验收时间引用。当前界面已通过语法及 HTTP 数据检查，实际浏览器视觉验收待完成。

## 1. 如何运行

```sh
npm test
npm run test:log
```

自动化测试使用固定数据和测试替身，不连接真实 facilitator、不访问 Base Sepolia、不调用真实 LLM、不发送测试 USDC。需要真实网络的验证使用 `live:preflight`、`live:check -- --pay` 或 `live:acceptance -- --pay`，其结果必须单独引用 `reports/live-*.json`。

## 2. 仓库原版 99 项测试分布

| 测试文件 | 数量 | 主要覆盖 |
| --- | ---: | --- |
| `test/adapters.test.js` | 17 | 配置脱敏、百炼/OpenAI 工具边界、x402 HTTP 握手、报价收款人校验、持久化签名重放、丢响应/超时一次性注入、确定性 nonce、恢复时禁止新签名 |
| `test/chain.test.js` | 14 | 钱包公开信息、RPC URL 安全、只读预检、网络/余额/报价校验、Transfer 唯一匹配、错误链/币种/金额拒绝、授权状态与交易发现 |
| `test/engine.test.js` | 23 | 正常任务、三策略、六故障、原子预算、幂等、撤销、unknown 预留、自动/手动恢复、重启、持久化、LLM 白名单和真实链策略限制 |
| `test/fault-rate.test.js` | 4 | `faultRate` 边界、稳定 seed、相同故障计划和参数拒绝 |
| `test/http.test.js` | 10 | API 输入校验、同源写操作、任务导出、链上核验证据新鲜度/唯一性、历史身份、unknown 阻止整任务核验、恢复 API |
| `test/mandate.test.js` | 6 | EIP-712 验签、篡改/错误范围拒绝、有效期和上限、真链强制签名、签名撤销、防重放、重启持久化 |
| `test/reconciliation.test.js` | 5 | Transfer 分段扫描、范围上限、授权推导、任务 unknown 探测、商户 pending 链上对账 |
| `test/statistics.test.js` | 4 | repeat/fault-rate/seed 参数、均值、样本标准差、95% 区间、跨重复汇总和状态计数 |
| `test/workload.test.js` | 8 | 冻结行情 checksum、24 小时负载、并发预算、故障位置、单笔/日上限、人工处理指标和 unknown 指标 |
| `test/x402-flow.test.js` | 8 | 官方 x402 SDK 的端到端替身流程、丢响应/超时原授权恢复、并发上限、撤销、重启恢复、小时线定价 |
| **总计** | **99** | **控制器、授权、HTTP、x402、链上核验逻辑、统计与工作负载** |

每个测试的英文稳定名称保留在对应 `test/*.test.js`；完整逐项运行列表在 [reports/test.log](reports/test.log)。

## 3. 关键不变量与对应测试

| 不变量 | 主要测试位置 |
| --- | --- |
| 同一 logical request 不应产生重复受控结算 | `engine.test.js`、`adapters.test.js`、`x402-flow.test.js` |
| 并发时完整控制器不能突破任务预算 | `engine.test.js`、`workload.test.js`、`x402-flow.test.js` |
| unknown 不能当作未付款，预算预留不能提前释放 | `engine.test.js`、`adapters.test.js`、`http.test.js` |
| 恢复必须复用原授权，不得重签或重新准入 | `adapters.test.js`、`engine.test.js`、`x402-flow.test.js` |
| 撤销后禁止新准入，但允许撤销前已准入请求收尾 | `engine.test.js`、`mandate.test.js`、`x402-flow.test.js` |
| 真实链任务必须使用已验签 mandate 和完整控制器 | `mandate.test.js`、`engine.test.js` |
| 模型不能扩展资产范围、预算或直接控制付款 | `adapters.test.js`、`engine.test.js` |
| 链上证据必须唯一匹配链、token、payer、payTo、金额和 Transfer | `chain.test.js`、`http.test.js` |
| 冻结行情必须通过结构与 checksum 校验 | `workload.test.js` |
| 三策略在同一 seed 下看到相同故障位置 | `fault-rate.test.js`、`statistics.test.js` |

## 4. 证据等级

| 等级 | 内容 | 能证明什么 | 不能证明什么 |
| --- | --- | --- | --- |
| T：自动测试 | 99 项测试和测试替身 | 代码分支、不变量、错误处理、API 和 x402 SDK 集成逻辑 | 真实 facilitator、RPC、区块打包或真实 LLM 可用性 |
| S：模拟实验 | `reports/benchmark*` | 三策略在相同任务/预算/故障下的可重复差异 | 链上性能或真实付款统计 |
| L：真实测试网 | `reports/live-*`、RPC Transfer 证据 | Base Sepolia 上指定交易确实发生、指定授权已使用 | 生产安全、真实资金价值、第三方商户或所有故障均通过 |

三类证据不得混写。特别是：自动测试 99/99 通过不等于五类真链故障全部通过。

## 5. 当前真实验收状态

- post-mandate 正常三资产：3/3 完成，3 笔、0.003 测试 USDC，3/3 RPC 核验。
- 五类故障首轮：实际确认 3 笔、0.003；撤销场景通过；超时和并发各恢复一笔延迟结算；其余九个授权仍 fail-closed。
- 24 根小时线：尚未执行真实链验收。

原始证据和限制见 [reports/README.md](reports/README.md)；老师反馈对应关系见本地笔记 `local-notes/TEACHER_FEEDBACK_IMPLEMENTATION.md`（未随仓库发布）。

## 6. 测试维护规则

发生以下变化时必须同步更新本文件和 README：

- 新增/删除测试导致总数或各文件数量变化；
- 修改预算、幂等、撤销、unknown、恢复或链上核验语义；
- 增加新工作负载、策略、故障场景或 API；
- 真实验收状态变化；
- 测试由替身改为外部网络，或证据等级发生变化。

更新后运行 `npm run test:log`，确保 `reports/test.log` 的 `fail 0`、`exit 0` 与文档一致。
