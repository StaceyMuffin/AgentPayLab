# 合并说明：AgentPay Lab 基座 + Codes 独有能力

本目录 `codes/` 是以队友的 AgentPay Lab 实验台为基座，吸收用户自己的 Codes x402 预算代理原型中独有且值得保留的能力后得到的合并工程。目录结构与运行方式沿用原实验台：纯 JavaScript、Node 22、Express、`node:sqlite`、官方 `@x402/*` 2.31、中文 Web 实验台。

合并完成后，`codes/` 是工作区里唯一的代码树。两棵原始代码树在归档必要证据后已删除；保留的归档件：

- `reports/real-run-codes-prototype.md`：原 Codes 原型的真实链上运行记录。
- `reports/real-x402-codes-prototype.md`：原 Codes 原型的 x402 说明。
- `fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json`：原始 Binance 快照。
- `reports/merged-live-acceptance.json`、`reports/merged-live-llm-acceptance.json`：合并版的链上验收。

## 从 Codes 移植的能力

| 能力 | Codes 中的来源 | 在本工程中的位置 |
| --- | --- | --- |
| 确定性 EIP-3009 nonce | `src/x402-real/deterministic-scheme.ts`、`client.ts` | [server/deterministic-scheme.js](server/deterministic-scheme.js)、[server/adapters.js](server/adapters.js) |
| 链上授权状态对账 | `src/x402-real/usdc.ts`（`authorizationState`、`AuthorizationUsed`） | [server/chain.js](server/chain.js) 的 `probeAuthorization` / `findAuthorizationTransaction` |
| Mandate 三层限额 | `src/protocol.ts`、`src/ledger.ts` | [server/engine.js](server/engine.js) 的 `mandates`、单笔上限、日限额 |
| 人工干预分类 | `src/metrics.ts` | `getTask()` 的 `humanInterventions` / `humanInterventionBreakdown` |
| 真实历史行情负载 | `src/fixture.ts`、`fixtures/btc-usd-1h-week.json` | [server/fixture.js](server/fixture.js)、[server/workloads.js](server/workloads.js)、[server/data.js](server/data.js) |
| 每第 5 次故障等实验口径 | `src/experiment.ts` | `runTask()` 的小时负载分支；结果与 Codes 的 24 次调用表一致 |

## 有意未移植

- **受限 LLM planner 模式**（LLM 只能选 fetch/retry/finish）：用户明确不纳入。现有 LLM 仍通过唯一受控工具 `get_market_data` 调用，资产范围与预算由执行器控制。
- **TypeScript 类型层、Postgres、多进程设计**：合并目标是保留 5017 的工程形态，不重写语言层。
- **Codes 的内存商户缓存**：5017 的独立 SQLite 商户 + fingerprint 更完整，保留 5017 的实现。

## 口径变化（写报告时必须说明）

1. **确定性 nonce**：nonce = `keccak256(JSON.stringify([taskId, paymentId]))`。同一逻辑付款的重试复用同一 EIP-3009 授权；真实链上最多结算一次。旧的 `live-authorizations.sqlite` 中历史授权仍按其存储的 nonce 处理。
2. **撤销语义**：沿用 5017 的“准入截止点”——撤销前已获准的付款可以完成；与 Codes 的“签名前二次检查”不同。小时负载的 `revoke_pending` 场景在第 5 根之后撤销，因此完整控制器完成 5/24，而不是 Codes 的 0/24。
3. **日限额**：默认 100 USDC，跨任务按 `mandateId` 累计当日 `spent + reserved`；仅完整控制器执行。默认值放宽是为了让同一引擎内的整组基准实验不会互相阻断；缩小该值即可演示拒绝。
4. **小时负载**：使用冻结的 Binance `BTCUSDT 1h` 快照（168 根，窗口 2026-11-07 → 2026-11-13），取最后 24 根（hour 144–167），每根 0.01 USDC。模拟与真实模式都按 `/market-data/hour/<hour>` 路由。来源 URL、抓取时间、原始/归一化哈希与校验命令见 [DATA.md](DATA.md)。
5. **人工干预**：按受影响的逻辑请求计数并分类（重复、已付未交付、未决、无视撤销），预算拒绝与用户主动撤销不计；保留原来的 `manualInterventions` 按钮事件计数作为兼容字段。

## 运行与验证

```sh
cd codes
npm test                 # 93 项
npm run benchmark        # 3 资产负载，6 场景 × 3 策略
npm run benchmark:hours  # 24 小时负载，输出 reports/benchmark-hours.*
npm start                # http://127.0.0.1:4317
```

界面中的“实验负载”可切换两种负载；“执行方式”的高级区可设置日限额。真实测试网任务每次小时线会实际支付 0.01 测试 USDC，24 根合计 0.24。

合并版链上验收（2026-11-16）：两笔 BTC 正常任务，脚本规划器与百炼 `qwen-plus` 各一笔，每笔 0.001 测试 USDC；交易 `0xe505df7f…c5ebd` 与 `0xdba31964…41c7`，独立 RPC Transfer 核验通过。仅覆盖正常路径；故障场景与 24 根小时线负载待重跑。

## 已知边界

- 模拟实验仍是单次确定性运行，不是统计结论。
- 链上授权探测为只读：`used=false` 不代表付款未提交（facilitator 可能仍在结算），因此不会释放预留。
- 商户 `pending` 行仍 fail-closed，需要外部核对；本次未实现商户端链上对账。
- 小时负载仅支持脚本模式；真实 LLM 仍只支持 3 资产负载。
- `.env` 的测试网钱包为项目 Codes 钱包：付款地址 `0x15d312e112a882dF8c5DD6409A85476c6A2726b8`，收款地址 `0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC`。`.env` 不应提交或外发。合并版的两笔真实验收见 `reports/merged-live-acceptance.json` 和 `reports/merged-live-llm-acceptance.json`；原 5017 钱包及其验收记录已按要求移除。
