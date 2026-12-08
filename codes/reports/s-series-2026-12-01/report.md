# MSBD5017 AgentPay Lab S 系列实验报告

2026 年 12 月 1 日，香港时间。代码版本为 GitHub `main` 提交 `6f2196e`。

## English Summary

This report compares three payment strategies for AgentPay Lab—per-call payment, request-level idempotency only, and a full controller that adds atomic budget reservation, cumulative budget enforcement, and admission checks after revocation—across ten deterministic local simulation scenarios executed once each, for thirty recorded tasks in total. All strategies share the same quotes, synthetic BTC/ETH/SOL snapshots, unit price of 0.001 USDC per record, and fault plans, so differences in the results isolate the effect of each control layer. Under per-call payment, duplicate settlement reached seven payments and 0.007 USDC; request-level idempotency eliminated duplicates but still overspent in the concurrent-budget scenario and admitted two new requests after revocation. The full controller recorded no duplicate payments, no overspend, and no post-revocation admissions, at the cost of delivering three fewer items because budget and revocation checks blocked those requests. Scenarios S8 and S9 show that payment settlement and data confirmation are independent outcomes: payments are still recorded faithfully while incomplete data or invalid merchant receipts raise delivery disputes. The document closes with a consolidated metrics table, notes on the scope of these results, and links to the raw JSON evidence and per-task metrics CSV, and it states how the runs can be reproduced through the local comparison API. The material is intended for readers of the AgentPay Lab repository who need the measured evidence behind the budgeted, signed micropayment design rather than a description of it.

---

## 摘要

本实验对比逐次付款、仅请求幂等和完整控制器在 10 个本地模拟场景中的表现。每个场景采用相同的报价、数据和故障计划，三种策略各执行一次，共记录 30 个任务。逐次付款组累计重复付款 7 笔，多付 0.007 USDC。加入请求幂等后，重复付款降为 0 笔，但在并发预算场景中仍超支 0.001 USDC，在途撤销后仍有 2 个新请求获准。完整控制器在本批实验中重复付款和超支均为 0，撤销后新准入为 0。不完整数据与无效收据均触发交付争议，付款仍如实记账。

## 实验方法

使用 BTC、ETH、SOL 固定合成快照，单价为每份 0.001 USDC。并发争预算场景 S5 的预算为 0.002 USDC，其余场景为 0.005 USDC。任务由同一确定性脚本规划，故障使用默认固定规则。比较开始前核对了本地的 100 个项目文件与 GitHub 原提交。10 轮均通过工作台本地比较接口运行，结果在历史记录中可查。

| 策略 | 付款规则 |
| --- | --- |
| 逐次付款 | 每次调用独立发起付款，重试使用新的付款标识。 |
| 仅请求幂等 | 同一逻辑请求重试时复用原付款结果，各个不同请求按单次金额判断。 |
| 完整控制器 | 在请求幂等的基础上加入原子预算预留、累计预算控制和撤销后的新准入检查。 |

重复付款按同一逻辑请求的额外结算统计。超支是模拟商户收款高出该轮任务预算的金额，账差是模拟商户收款减去客户端记账金额。交付以进入任务结果的数据为准。撤销后新准入与撤销后才被记录的结算分别统计。S8 和 S9 的交付故障规则对三种策略一致。

## 逐场结果

三组策略单元格依次给出**付款笔数 / 重复笔数 / 交付份数**。每轮目标均为 3 份数据。金额单位为模拟 USDC。

| 编号与场景 | 逐次付款 | 仅请求幂等 | 完整控制器 | 关键观测 |
| --- | ---: | ---: | ---: | --- |
| S1 正常执行 | 3 / 0 / 3 | 3 / 0 / 3 | 3 / 0 / 3 | 三组各支出 0.003，账差均为 0。 |
| S2 响应丢失后的重试 | 4 / 1 / 3 | 3 / 0 / 3 | 3 / 0 / 3 | 首笔 BTC 已结算后丢失响应。逐次付款为 BTC 扣款两次，产生 0.001 账差。 |
| S3 付款后超时 | 4 / 1 / 3 | 3 / 0 / 3 | 3 / 0 / 3 | 在结算后的响应边界注入超时。逐次付款重复扣 0.001，两组幂等沿用原付款。 |
| S4 重复提交相同请求 | 4 / 1 / 3 | 3 / 0 / 3 | 3 / 0 / 3 | BTC 重复提交。逐次付款多付 0.001，商户与客户端都记下了这笔费用，账差为 0。 |
| S5 并发请求与预算竞争 | 3 / 0 / 3 | 3 / 0 / 3 | 2 / 0 / 2 | 前两组各超支 0.001。完整控制器支出 0.002，SOL 先等待预算，随后因预算耗尽被拒绝。 |
| S6 付款途中撤销 | 3 / 0 / 3 | 3 / 0 / 3 | 1 / 0 / 1 | 前两组各有 2 个请求在撤销后获准。完整控制器完成撤销前已获准的 BTC，拦截 ETH 和 SOL。 |
| S7 网络断开 | 4 / 1 / 3 | 3 / 0 / 3 | 3 / 0 / 3 | 商户记账后的模拟断线。结果与 S2 一致，两种故障共用结算后响应中断路径。 |
| S8 不完整数据 | 3 / 0 / 2 | 3 / 0 / 2 | 3 / 0 / 2 | 三组都记录了 BTC 已付款、数据证据无效和交付争议。任务输出只包含 ETH 和 SOL。 |
| S9 无效商户收据 | 3 / 0 / 2 | 3 / 0 / 2 | 3 / 0 / 2 | 三组都记录了完整数据、收据证据无效和交付争议。任务输出只包含 ETH 和 SOL。 |
| S10 异常并发重试 | 6 / 3 / 3 | 3 / 0 / 3 | 3 / 0 / 3 | 同一 BTC 请求并发提交 4 次。逐次付款结算 4 次，总支出 0.006，超支 0.001。两组幂等对 BTC 各结算 1 次。 |

## 汇总与解释

| 指标（10 个场景合计） | 逐次付款 | 仅请求幂等 | 完整控制器 |
| --- | ---: | ---: | ---: |
| 模拟商户结算笔数 | 37 | 30 | 27 |
| 重复付款笔数 | 7 | 0 | 0 |
| 重复付款金额（USDC） | 0.007 | 0 | 0 |
| 模拟商户收款金额（USDC） | 0.037 | 0.030 | 0.027 |
| 超支金额（USDC） | 0.002 | 0.001 | 0 |
| 账差（USDC） | 0.003 | 0 | 0 |
| 成功交付 | 28/30 | 28/30 | 25/30 |
| 交付争议 | 2 | 2 | 2 |
| 撤销后新准入 | 2 | 2 | 0 |
| 明确触发的人工对账或恢复操作 | 0 | 0 | 0 |
| 预计需人工处理的请求数 | 9 | 4 | 2 |

**幂等的作用可以从逐次付款组与仅请求幂等组的差异看出来。** S2 中，三组的 BTC 都尝试了两次，只有逐次付款组生成新的付款标识。它交付了全部数据，支出也在预算内，但商户已收 0.004 USDC，客户端只记了 0.003 USDC。S4 则出现了账差为 0 的重复付款，因为两次结算都被记账。重复付款、超支和账差各自反映不同问题。

**总预算和撤销控制的作用可以从仅请求幂等组与完整控制器组的差异看出来。** S5 中，每份数据都是不同的付款请求，仅幂等组仍花了 0.003 USDC，超过预算 50%。完整控制器在观测到的准入及预留关闭事件上，已支出与预留之和始终在预算内。S6 显示撤销是新请求的准入截止点，撤销前已准入的 BTC 仍可晚于撤销时间结算。完整控制器比仅请求幂等组少交付的 3 份数据，来自 S5 的 1 个预算拦截与 S6 的 2 个撤销拦截。

**S8 和 S9 说明付款入账与数据确认是两个独立结果。** 三种策略在每个场景都记录了 3 笔已结算付款，却只交付 2 份数据。审计记录将 BTC 标为「已结算」和「交付有争议」。两轮分别展示了缺少有效数据和缺少有效商户收据的处理，回应了老师要求同时提供两类证据的反馈。

「预计需人工处理」按受影响请求计算。实际人工操作来自事件日志中的对账或手动恢复，两个指标单独报告。

## 结论适用范围

本批结果是固定负载下每个场景一次的本地模拟证据。S3 测试结算后的客户端超时，S7 测试同一响应中断路径的模拟断线。S8 和 S9 使用注入的交付证据状态，独立商户收据验签与数据绑定属于专项验收 F1。授权最终确认未使用后的自动释放、候补重新准入属于 F2。Base Sepolia 交易与最终确认另行验收。

## 原始证据

- 逐场请求参数、比较 ID、任务 ID、商户流水、审计与事件时间线。[完整 JSON](results.json)
- 30 个任务的逐行指标，金额为 USDC 微单位，1 USDC 等于 1,000,000 微单位。[指标 CSV](metrics.csv)
- 实验运行通过本机 `POST /api/comparisons` 接口，使用 JSON 内各场景的 `payload` 可复现。实验台「对照实验」历史记录支持逐轮打开对应任务。[实验台历史记录](http://127.0.0.1:4330/#compare)
