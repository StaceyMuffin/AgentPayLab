# 数据来源与可复现性

## English Summary

This document is the single source of truth for the market data used under `codes/`, and it should be consulted before citing any price, analysis result, or experimental number so that the reader knows which dataset is in play. It defines two datasets: a hard-coded three-asset mock snapshot (BTC, ETH, SOL) served from `server/data.js` purely to exercise the paid-data task flow, and a frozen 168-bar Binance BTCUSDT 1h historical snapshot of which the last 24 bars (hour 144–167) are used as the default payload at 0.01 USDC per bar. It records the snapshot identifiers, time windows, raw and normalized SHA-256 hashes, and fixture file locations, then explains how the runtime loads data (`server/fixture.js`, `DATA_MODE=synthetic`, the local x402 merchant and the Qwen agent all returning the same fixed data) and the fact that no live market API is ever called. A validation section gives the exact commands to recompute the hashes and run the tests, and the closing sections explain why the data is deliberately fixed (so the three-arm comparison differs by budget, idempotency and revocation logic rather than by price movement) and draw the line between "realistic" and "real-time". It matters to anyone reproducing or interpreting this repo's results because it defines the provenance, integrity, and limits of every number the AgentPay Lab experiment reports.

---

本文件是 `codes/` 市场数据的唯一来源说明。引用价格、分析结果或实验数字前，先确认对应的是哪套数据。

## 一、两套数据

| 负载 | 数据性质 | 来源 | 运行时是否联网 |
| --- | --- | --- | --- |
| 3 资产（BTC / ETH / SOL） | **Mock / 合成数据** | `server/data.js` 中写死的教学快照 | 否 |
| 24 小时线（BTC） | **真实历史数据，已冻结** | Binance `BTCUSDT` 1h K 线 | 否 |

### 1. 3 资产合成快照

位置：[server/data.js](server/data.js#L8)

| 资产 | 价格 | 24h 变化 | 24h 成交量 |
| --- | ---: | ---: | ---: |
| BTC | 68,250 | +1.8% | 28,400,000,000 |
| ETH | 3,480 | -0.6% | 12,600,000,000 |
| SOL | 152.4 | +3.2% | 3,100,000,000 |

- `source: "synthetic"`
- `snapshotId: "demo-2026-11-14"`
- `asOf: "2026-11-14T00:00:00.000Z"`
- 这些值不是从交易所抓取的，也不是某个真实时刻的行情；只用于验证付费数据任务流程，不能用于价格结论或投资建议。

### 2. 24 根小时线（真实历史快照）

- 交易对：Binance `BTCUSDT`，1h
- 原始 URL：`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=168&endTime=1794614399999`
- 抓取时间：`2026-11-14T06:24:13.242Z`
- 根数：168
- 窗口：`2026-11-07T00:00:00.000Z` → `2026-11-13T23:00:00.000Z`
- `asOf`：`2026-11-13T23:59:59.999Z`
- 默认取用：最后 24 根，hour 144–167
- 单价：0.01 USDC / 根
- `source: "binance-snapshot"`
- `snapshotId: "binance-b1d24031155d"`
- 展示名称：`BTC` / `BTC-USD`；实际数据对是 Binance `BTCUSDT`
- 原始 SHA-256：`252dd98dbf2aed2d8ab6521184084ee492ec59e533a387bd4b40739aa2d86897`
- 归一化 SHA-256：`b1d24031155d0ceb4056671bb6e2df5af458c5cad44ba0c36d9b55071f807df9`

文件：

- 归一化快照：[fixtures/btc-usd-1h-week.json](fixtures/btc-usd-1h-week.json)
- 原始 Binance 响应归档：[fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json](fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json)

这是一份**真实抓取过的历史数据**，不是 mock；但它已经冻结，不是实时行情。

## 二、运行时如何使用

- `server/fixture.js` 只读取本地 `fixtures/btc-usd-1h-week.json`；启动时校验根数、hour 连续性、OHLCV 合法性和 checksum。
- `DATA_MODE=synthetic` 会强制使用 3 资产合成快照，24 根小时线负载不可用。
- 真实 x402 模式由本地商户 [server/live-merchant.js](server/live-merchant.js) 返回**同一套固定数据**；真实的是付款与结算，不是行情。
- 真实 Qwen Agent 通过 `get_market_data` 拿到**同一套固定数据**。
- 运行时唯一的外部请求是 Base Sepolia RPC / facilitator（付款）和可选的 Qwen API（模型）；**没有实时行情 API**。

## 三、校验方法

```sh
cd codes

# 原始归档文件应与 meta.rawSha256 一致
shasum -a 256 fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json

# 归一化 candles 重算 checksum，应与 meta.normalizedSha256 一致
node --input-type=module -e "
import { loadFixture, fixtureChecksum } from './server/fixture.js';
const fixture = loadFixture();
console.log('count:', fixture.candles.length);
console.log('computed:', fixtureChecksum(fixture.candles));
console.log('recorded:', fixture.meta.normalizedSha256);
"

# 测试也会验证快照与 checksum
npm test
```

本地已核对：

- 原始文件实际 SHA-256 = `meta.rawSha256`。
- 归一化 candles 重算 checksum = `meta.normalizedSha256`。

说明：本机当前重新访问 Binance URL 时遇到 TLS 证书 subject 不匹配（可能是本地网络/代理拦截），因此没有做在线重抓对比。归档文件完整性已本地验证；历史 K 线本身应当是稳定的。任何刷新都必须同时更新 raw/normalized 哈希和 `snapshotId`，不能静默替换文件。

## 四、固定数据意味着什么

- 数据固定是为了让三臂对照看到同一份输入，差异来自预算/幂等/撤销机制，而不是行情波动。
- 默认模拟 benchmark 的故障位置也是固定的，所以计数可复现；延迟、时间戳、任务 ID 会变化。
- 需要统计分布时，用 `npm run benchmark -- --repeat N --fault-rate R --seed S`；故障位置随 seed 变化。
- 真实链结果不确定：交易哈希、nonce、区块号、延迟和故障时序都会变化。
- Qwen 的文本输出也可能变化；支付控制仍由 Broker 强制。

## 五、「真实感」的边界

「真实感」不是「实时」。准确说，24 根小时线负载提供的是两件事：

1. **真实来源**：这些 OHLCV 是 Binance BTCUSDT 1h 的真实历史数据，不是编造的；文件有原始/归一化哈希，可以核验。
2. **更接近真实的多调用工作量**：24 次购买、$0.24 预算、24 份数据、每小时一个决策点，比 3 次 $0.001 的合成快照更能暴露预算累积、重复付款、并发、重试和撤销问题；故障点也更多（每第 5 根，共 5 处）。

但它**不是**：

- 实时行情：运行时不会请求 Binance，数据冻结在 2026-11-13；
- 当前市场判断：分析结果只针对这份历史快照，不是投资建议；
- 真实交易：付款在 Base Sepolia 测试网，用测试 USDC。

3 资产 mock 的价值是便宜、快速、完全可控；24 根小时线的价值是真实历史来源和更接近实际的调用结构。两者都不提供「实时真实感」。如果以后需要实时行情，正确做法是在任务开始时抓一份快照并让三臂共用，或者明确接入实时数据源；当前实现没有这样做。

相关记录：本地笔记 `local-notes/DEVLOG.md`（未随仓库发布）、[reports/README.md](reports/README.md)。
