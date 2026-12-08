# 实验报告与证据目录（reports）

## English Summary

This directory is the evidence index for the AgentPay Lab course project, holding simulated benchmark runs alongside real on-chain acceptance records, transfer scans and test logs. The benchmark artifacts cover two workloads — a 3-asset payload and a 24-hour-line BTCUSDT snapshot — each run across 6 scenarios and 3 strategies, with repeated runs (5 repetitions at `faultRate=0.5`, `seed=7`) provided where statistical conclusions are needed. The live records document real Base Sepolia payments of 0.001 test USDC per task: a pre-mandate planner run, a pre-mandate `qwen-plus` model run, a post-mandate normal-path acceptance of 3 payments with 3/3 RPC verification, and a five-fault round whose first-round raw observations are kept separate from the later nonce reconciliation and authorization recovery. The index also notes which records do not yet exist — notably the 24-hour-line live acceptance and a final report in which all five fault classes pass. Before relying on any figure, confirm its source and how it was produced; benchmark entries are simulated rather than on-chain statistics, and the `transfer-scan.json` result is bounded to an explicit block window. Because the evidence currently retains public testnet addresses and transaction hashes (no real funds), run `npm run sanitize` to replace them with placeholders before pushing to a public repository.

---

本目录同时保存模拟实验、真实链上验收、扫描结果和测试日志。引用数字前先确认来源和运行方式。

**中文阅读提示**：JSON 标准不支持 `//` 或 `/* */` 注释，因此本目录的 JSON 证据把中文说明放在第一个 `_中文说明` 字段；该字段只是阅读元数据，不参与实验计算。英文 Markdown 归档使用文件开头的 HTML 注释。CSV 为保持标准表格兼容性不插入注释行，其中文口径以本索引为准。

**数据来源**：3 资产负载是 `server/data.js` 中的合成快照；24 根小时线是 Binance BTCUSDT 1h 的真实历史快照（已冻结）。两者都不是实时行情。完整来源、时间窗、哈希与校验命令见 [../DATA.md](../DATA.md)。

**状态定义**：请求、支付授权、任务和撤销的状态图见 [../STATE.md](../STATE.md)；报告 A.5 也包含请求/支付状态图。

**项目与测试索引**：项目全部模块和文件职责见 [../PROJECT_INVENTORY.md](../PROJECT_INVENTORY.md)；99 项测试覆盖矩阵见 [../TESTING.md](../TESTING.md)。

**公开仓库提示**：当前证据保留测试网公开地址和交易哈希（没有真实资金）；推送到公开仓库前运行 `npm run sanitize` 替换为占位符。

| 文件 | 内容 | 来源 / 口径 |
| --- | --- | --- |
| `benchmark.json` / `benchmark.csv` | 3 资产负载，6 场景 × 3 策略，每格 1 次 | 默认 `npm run benchmark`，确定性模拟 |
| `benchmark-hours.json` / `benchmark-hours.csv` | 24 根小时线负载，6 场景 × 3 策略，每格 1 次 | `npm run benchmark:hours`，确定性模拟 |
| `benchmark-summary.csv` | 默认单次运行的汇总（均值/标准差为 0 或单样本） | 默认 benchmark |
| `benchmark-repeated.json` | 5 次重复 × 18 组，`faultRate=0.5`、`seed=7`；含 `config`、`repetitions`、`summary` | `npm run benchmark -- --repeat 5 --fault-rate 0.5 --seed 7` |
| `benchmark-repeated.csv` | 第一次重复的逐行结果，兼容原 CSV 结构 | 同上 |
| `benchmark-repeated-summary.csv` | 每场景/策略的均值、标准差、状态计数 | 同上 |
| `merged-live-acceptance.json` | 更新版脚本规划器真实任务：1 笔 0.001 USDC | Base Sepolia，真实付款 + 独立 RPC 核验；早于 signed mandate |
| `merged-live-llm-acceptance.json` | 更新版百炼 `qwen-plus` 真实任务：1 笔 0.001 USDC | Base Sepolia，真实模型 + 真实付款 + RPC 核验；早于 signed mandate |
| `live-acceptance.json` | post-mandate 正常路径：3 笔 × 0.001 USDC，3/3 核验 | `npm run live:acceptance -- --scenario normal --pay`；principal 回退为付款私钥 |
| `live-acceptance-faults.json` | post-mandate 五类故障首轮原始报告 | 真实 Base Sepolia；撤销通过，其余四场景首轮失败并出现 11 个 unknown |
| `live-acceptance-faults-reconciliation.json` | 首轮后的 nonce 对账、Transfer 核验与原授权恢复 | 3 笔、共 0.003 测试 USDC；0 重复、0 超支；9 个未使用授权继续 fail-closed |
| `transfer-scan.json` | 最近 12 个区块的 Transfer 扫描，0 笔 | `npm run scan:transfers`，有界窗口；空结果不证明不存在 |
| `test.log` | 最近一次完整测试输出（99/99） | `npm run test:log` |
| `real-run-codes-prototype.md` | 合并前 Codes 原型的 6 笔真实链上运行 | 历史证据，归档自原 `Codes-original` |
| `real-x402-codes-prototype.md` | 合并前 Codes 原型的 x402 说明 | 历史证据，归档自原 `Codes-original` |
| `qwen-wallet-integration-2026-12-01/` | 真实百炼 `qwen-plus` + x402 钱包接入验收（1 笔 0.001 测试 USDC、RPC 核验、145/145 测试日志与源码哈希） | 2026-12-01 真链单笔验收（L）+ 自动测试（T）；普通 USDC 转账未做真链成功验收 |
| `s-series-2026-12-01/` | S1–S10（含压力与交付故障）× 3 策略共 30 个任务的模拟对照报告与原始 CSV/JSON | 2026-12-01 本地模拟对照（S），基于 `6f2196e` |
| `s-series-rerun-2026-12-01-205731/` | S1–S10 × 3 策略模拟对照 20:57 复跑原始 CSV/JSON | 2026-12-01 本地模拟复跑（S），结果与首轮一致 |

## 尚未生成的记录

- `live-acceptance-hours.json`：24 根小时线真链验收。预计 0.24 测试 USDC。
- 五类故障已经执行 `--pay`，但尚未形成“五类全部通过”的最终报告：`revoke_pending` 通过；`timeout_after_payment` 和 `concurrent` 各有一笔延迟结算被安全恢复；`lost_response`、`duplicate` 及其余请求仍受未决授权影响。九个 `used=false` 授权在失效后还需再次核验。

## 说明

- `benchmark*` 是**模拟**结果，不是链上统计结论。
- 默认 benchmark 每个格子只跑一次；需要统计结论时使用 `--repeat` 与 `--fault-rate`，并引用 `benchmark-repeated-summary.csv`。
- 核心指标同时导出：带符号预算偏差 `budgetDeviationMicros`、正值超支 `overspendMicros`、预计需人工处理 `estimatedHumanInterventions` 和实际人工操作 `actualManualActions`；旧的 `humanInterventions` / `manualInterventions` 仅为兼容字段。
- `merged-live-*` 是**真实链上**记录；当前保留公开测试网地址和交易哈希（无真实资金），推送公开仓库前运行 `npm run sanitize`。它们早于 EIP-712 mandate，不能证明签名 mandate 已在真链路径验收。
- `live-acceptance-faults.json` 是首轮结束时的原始观察，不能用后续链上事实覆盖；后续事实单独保存在 `live-acceptance-faults-reconciliation.json`。
- `transfer-scan.json` 只覆盖显式区块窗口；不要把它当作“没有其他付款”的证明。
- 代码改动与命令记录见本地笔记 `../local-notes/DEVLOG.md`（未随仓库发布）。
