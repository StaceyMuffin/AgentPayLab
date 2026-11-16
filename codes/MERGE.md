# 代码合并与更新说明（MERGE）：基于 2026-11-14 的 `5017/` 文件夹版本

本目录 `codes/` 是在 2026-11-14 的 `5017/` 文件夹版本基础上更新：保留 AgentPay Lab 实验台，并吸收用户自己的 Codes x402 预算代理原型中独有且值得保留的能力。目录结构与运行方式沿用该版本：纯 JavaScript、Node 22、Express、`node:sqlite`、官方 `@x402/*` 2.31、中文 Web 实验台。

状态机与状态图见 [STATE.md](STATE.md)；老师反馈的逐项落实见 [TEACHER_FEEDBACK_IMPLEMENTATION.md](TEACHER_FEEDBACK_IMPLEMENTATION.md)。

合并完成后，`codes/` 是工作区里唯一的代码树。两棵原始代码树在归档必要证据后已删除；保留的归档件：

- `reports/real-run-codes-prototype.md`：原 Codes 原型的真实链上运行记录。
- `reports/real-x402-codes-prototype.md`：原 Codes 原型的 x402 说明。
- `fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json`：原始 Binance 快照。
- `reports/merged-live-acceptance.json`、`reports/merged-live-llm-acceptance.json`：更新版的链上验收。

## 从 Codes 移植的能力

| 能力 | Codes 中的来源 | 在本工程中的位置 |
| --- | --- | --- |
| 确定性 EIP-3009 nonce | `src/x402-real/deterministic-scheme.ts`、`client.ts` | [server/deterministic-scheme.js](server/deterministic-scheme.js)、[server/adapters.js](server/adapters.js) |
| 链上授权状态对账 | `src/x402-real/usdc.ts`（`authorizationState`、`AuthorizationUsed`） | [server/chain.js](server/chain.js) 的 `probeAuthorization` / `findAuthorizationTransaction` |
| Mandate 三层限额 | `src/protocol.ts`、`src/ledger.ts` | [server/mandate.js](server/mandate.js) 的 EIP-712 用户授权 + [server/engine.js](server/engine.js) 的 registry、原子预留和三层上限 |
| 人工处理指标分类 | `src/metrics.ts` | `getTask()` 的 `estimatedHumanInterventions` / `actualManualActions` / `humanInterventionBreakdown`；旧字段保留为兼容别名 |
| 真实历史行情负载 | `src/fixture.ts`、`fixtures/btc-usd-1h-week.json` | [server/fixture.js](server/fixture.js)、[server/workloads.js](server/workloads.js)、[server/data.js](server/data.js) |
| 每第 5 次故障等实验口径 | `src/experiment.ts` | `runTask()` 的小时负载分支；结果与 Codes 的 24 次调用表一致 |

## 有意未移植

- **受限 LLM planner 模式**（LLM 只能选 fetch/retry/finish）：用户明确不纳入。现有 LLM 仍通过唯一受控工具 `get_market_data` 调用，资产范围与预算由执行器控制。
- **TypeScript 类型层、Postgres、多进程设计**：合并目标是保留 5017 的工程形态，不重写语言层。
- **Codes 的内存商户缓存**：5017 的独立 SQLite 商户 + fingerprint 更完整，保留 5017 的实现。

## 口径变化（写报告时必须说明）

1. **确定性 nonce**：nonce = `keccak256(JSON.stringify([taskId, paymentId]))`。同一逻辑付款的重试复用同一 EIP-3009 授权；真实链上最多结算一次。旧的 `live-authorizations.sqlite` 中历史授权仍按其存储的 nonce 处理。
2. **撤销语义**：沿用 5017 的“准入截止点”——撤销前已获准的付款可以完成；与 Codes 的“签名前二次检查”不同。小时负载的 `revoke_pending` 场景在第 5 根之后撤销，因此完整控制器完成 5/24，而不是 Codes 的 0/24。
3. **日限额**：默认未签名模拟授权为 100 USDC；签名授权使用用户签署的 `dailyCapMicros` 作为硬上限。两者都跨任务按 `mandateId` 累计当日 `spent + reserved`。签名任务只允许完整控制器；弱策略仅用于未签名模拟对照。
4. **小时负载**：使用冻结的 Binance `BTCUSDT 1h` 快照（168 根，窗口 2026-11-07 → 2026-11-13），取最后 24 根（hour 144–167），每根 0.01 USDC。模拟与真实模式都按 `/market-data/hour/<hour>` 路由。来源 URL、抓取时间、原始/归一化哈希与校验命令见 [DATA.md](DATA.md)。
5. **人工处理指标**：`estimatedHumanInterventions` 按受影响的逻辑请求计数并分类（重复、已付未交付、未决、无视撤销），是异常影响代理指标；`actualManualActions` 只统计明确触发的对账和手动恢复。预算拒绝与用户主动撤销不计；旧的 `humanInterventions` / `manualInterventions` 保留为兼容字段。
6. **预算指标**：新增带符号的 `budgetDeviationMicros = settledMicros - initial task budget`；`overspendMicros` 只保留正值，`ledgerDifferenceMicros` 只表示商户与客户端账本差额。

## 运行与验证

```sh
cd codes
npm test                 # 99 项
npm run benchmark        # 3 资产负载，6 场景 × 3 策略
npm run benchmark:hours  # 24 小时负载，输出 reports/benchmark-hours.*
npm start                # http://127.0.0.1:4317
```

界面中的“实验负载”可切换两种负载；“执行方式”的高级区可设置日限额。真实测试网任务每次小时线会实际支付 0.01 测试 USDC，24 根合计 0.24。

更新版链上验收（2026-11-16）：两笔 BTC 正常任务，脚本规划器与百炼 `qwen-plus` 各一笔，每笔 0.001 测试 USDC；交易 `0xe505df7f7dae8080473251c31be160243cdad739926cdba7067b1136988c5ebd` 与 `0xdba31964bfb285d0339a858cad42920cb564530f6208dbf504e9655a17ad41c7`，独立 RPC Transfer 核验通过。这两笔早于 EIP-712 mandate 合入，只覆盖 x402 正常路径。签名 mandate 合入后，`npm run live:acceptance -- --scenario normal --pay` 又完成 3/3、0.003 USDC（交易 `0xeee2901f…c76e`、`0x4bfdea9d…8491`、`0xf9bb1f85…cc14`）；mandate principal 回退为付款私钥，仅用于本地验收。signed mandate 的故障场景与 24 根小时线负载待重跑。

## 已知边界

- 模拟实验仍是单次确定性运行，不是统计结论。
- 链上授权探测为只读：`used=false` 不代表付款未提交（facilitator 可能仍在结算），因此不会释放预留。
- 商户 `pending` 行若保存了 payer/nonce，可通过 `POST /reconcile` 用链上授权对账；缺少 payer/nonce 的行仍 fail-closed。
- 小时负载仅支持脚本模式；真实 LLM 仍只支持 3 资产负载。
- `.env` 的测试网钱包为项目 Codes 钱包：付款地址 `0x15d312e112a882dF8c5DD6409A85476c6A2726b8`，收款地址 `0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC`。2026-11-14 的 `5017/` 版本曾使用付款 `0x3De1568eE6C3dbB6791B2CBC734ae5E3a0befce8`、收款 `0xb16AeB673CA2c5b874dfB100f1F00475BBb7f830`（3 笔，现已不再配置）。`.env` 不应提交或外发；推公开仓库前运行 `npm run sanitize`。更新版的两笔真实验收见 `reports/merged-live-acceptance.json` 和 `reports/merged-live-llm-acceptance.json`。
