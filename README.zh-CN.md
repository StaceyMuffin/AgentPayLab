# AgentPay Lab

[English](README.md) | [中文](README.zh-CN.md)

AgentPay Lab 是 MSBD5017 课程项目，研究 AI Agent 购买付费 API 服务时的预算控制、支付恢复与交付审计。系统结合任务预算、签名支出授权、分层委托和交付验证，使用 Node.js、Express、SQLite 与 x402 v2 SDK 实现。

应用包含实验工作区、三策略对照界面和 Qwen 对话入口。默认模拟模式无需钱包或模型 API Key；配置可选接入后，可使用 Qwen 工具调用及 Base Sepolia 测试 USDC 付款。

## 1. 快速开始

环境要求：**Node.js 22.13.0 或更新版本**及 npm。安装依赖需要联网；安装完成后，默认模拟流程在本地运行。

在仓库根目录执行：

```sh
node --version   # 需要 22.13.0 或更新版本
cd codes
npm ci --ignore-scripts
cp .env.example .env
npm test
npm start
```

仅首次配置时复制 `.env.example`，已有 `.env` 时保留原配置。模板默认设置 `PORT=4317`、`X402_ENABLED=false`，可选密钥均为空。

打开 **http://127.0.0.1:4317/#workspace**。若修改了 `PORT`，请使用相应端口；终端会输出实际地址。按 **Ctrl+C** 停止服务，已持久化的历史记录保留在 `data/` 下。

| 页面 | 路径 | 用途 |
| --- | --- | --- |
| 实验工作区 | `/#workspace` | 执行任务，查看预算与授权，恢复付款，导出结果。 |
| 策略对照 | `/#compare` | 使用本地模拟比较三种应用策略。 |
| Agent 对话 | `/#agent` | 配置模型端点后使用 Qwen 对话。 |
| 接入说明 | `/#connections` | 查看配置，执行只读测试网预检。 |

README 的语言选择不改变应用界面的语言。

## 2. 功能与架构

- **预算准入：**请求执行前检查已支出与未决预留之和，在 SQLite `BEGIN IMMEDIATE` 事务内预留本次价格。
- **签名授权：**EIP-712 mandate 绑定授权人、Agent、资源范围、收款人、网络、资产、限额与有效期。第二版支持父子授权签名及跨后代任务的累计限额。
- **幂等与恢复：**持久化付款标识及原授权，重试时恢复原购买。结果不确定时保留预算，直至对账确认已结算或过期未付款。
- **撤销：**任务或授权链撤销后拒绝新准入；截止点之前获准的请求仍可结算或恢复交付。
- **交付验证：**检查返回数据、x402 商户回执及将数据绑定到付款的 `agentpay.delivery.v1` 签名。交付争议保留已确认的支出。
- **审计与费用：**查看请求、付款、预留及事件，导出任务 JSON 和指标 CSV。服务费、模型用量与可获取的网络费用证据分别记录。

工作区规划器提出资源请求，服务端执行授权与预算控制。mandate 注册表和预算账本保存在本地 SQLite 中。测试网购买通过买方适配器、独立商户服务、facilitator 与独立 RPC 核验完成。Qwen 对话采用单独的会话预算，与工作区的 mandate 分层委托分开管理。

## 3. 数据负载与对照场景

价格和预算采用整数 micro-USDC：**1 USDC = 1,000,000 micro-USDC**。

| 负载 | 数据 | 每单位价格 | 默认任务预算 |
| --- | --- | ---: | ---: |
| `assets` | BTC、ETH、SOL 固定合成快照 | 0.001 USDC | 0.005 USDC |
| `hours` | 冻结的 Binance BTCUSDT 小时线快照中的最后 24 根 | 0.01 USDC | 0.24 USDC |

两套负载均读取本地数据，测试网模式也使用相同数据。来源与快照校验和见 [DATA.md](DATA.md)。

| 策略 ID | 应用行为 |
| --- | --- |
| `baseline` | 每次尝试独立付款，仅检查单次上限。 |
| `idempotent` | 同一逻辑购买复用付款标识，不执行任务累计预算与撤销控制。 |
| `controlled` | 加入原子预留、累计限额、撤销检查与对账。 |

三种策略采用相同的交付检查。这是应用层策略对照；测试网任务使用 `controlled`，弱对照策略仅用于模拟。

| 场景 ID | 注入条件 |
| --- | --- |
| `normal` | 正常购买 |
| `lost_response` | 付款后响应丢失 |
| `timeout_after_payment` | 在付款后的响应边界注入超时 |
| `duplicate` | 重复提交 |
| `concurrent` | 多个请求争用共享预算 |
| `revoke_pending` | 付款在途时撤销授权 |
| `stress_network_drop` | 商户记账后连接中断 |
| `stress_partial_response` | 返回数据不完整 |
| `stress_invalid_receipt` | 商户回执无效 |
| `stress_duplicate_retry` | 同一逻辑请求同时提交四次 |

最后四个场景仅支持模拟。benchmark 脚本中，`concurrent` 场景的资产负载预算为 0.002 USDC，小时线负载预算为 0.12 USDC；其他场景使用对应负载的默认预算。

## 4. 测试与实验复现

以下命令均在 `codes/` 中执行，使用本地快照、模拟或注入的链状态响应，不提交测试网交易，也不调用模型。

### 自动化测试

```sh
npm test
```

本次核验中，当前版本 **152 项测试全部通过**，覆盖预算准入、分层委托、撤销、恢复、回执、HTTP 行为、Agent 工具及费用记录。`npm run test:log` 执行同一套测试并覆盖 `reports/test.log`。

### 复现报告中的本地评估

```sh
npm run feedback:check -- ../report-validation
npm run receipt:verify -- ../report-validation/trusted-request.json ../report-validation/merchant-response.json
```

`feedback:check` 生成以下内容：

- 十个场景 × 三种策略 × 三次重复，共 **90 个任务运行**，保存为 30 组对照记录。
- 五次委托实验：父级上限 0.005 USDC，两个工作 Agent 分别获得 0.003 和 0.002 USDC，三个任务合计需求为 0.006 USDC。
- 三种注入恢复结果：过期未付款、已结算和结果未知。
- 签名响应样例，以及供离线回执验证使用的原始受信请求。

输出目录包含 `results.json`、签名授权样例、`trusted-request.json`、`merchant-response.json` 和 `example-data.json`。指定输出目录后，不再使用脚本保留的历史默认目录。重复使用同一目录会覆盖其中的生成文件。

### 其他 benchmark

```sh
npm run benchmark -- --out local-assets
npm run benchmark -- --stress --out local-stress
npm run benchmark -- --repeat 20 --fault-rate 0.3 --seed 7 --out local-repeated
npm run benchmark:hours -- --repeat 10 --fault-rate 0.2 --out local-hours
```

标准 benchmark 运行六个场景，`--stress` 仅选择额外四个场景。每条命令输出 `reports/<前缀>.json`、`<前缀>.csv` 和 `<前缀>-summary.csv`。重复实验 JSON 保留各轮记录，主 CSV 记录首轮结果，summary 汇总全部轮次。前缀仅使用小写字母、数字和连字符。

### 审计演示

```sh
npm run demo:audit
```

若未通过 `PORT` 覆盖端口，打开 **http://127.0.0.1:4388/#workspace**。演示在内存中创建签名委托树及不完整数据争议：其中一个工作 Agent 付款三次、两份交付通过，父级总支出为 0.005 模拟 USDC。退出后演示状态清除。

## 5. 可选 Qwen 接入

在本地 `.env` 填写以下内容，并重新运行 `npm start`：

```dotenv
DASHSCOPE_API_KEY=<YOUR_API_KEY>
DASHSCOPE_MODEL=qwen-plus
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
```

API Key 与端点需属于相同服务地域。打开 `/#agent` 后，可先输入：“查询钱包余额和当前会话预算，不要付款。”

工具支持钱包与预算查询、服务目录、账单、付款、原付款恢复、RPC 核验、对账及普通 USDC 转账。默认会话预算为 0.1 测试 USDC，可由用户调整，模型没有提高预算的工具。私钥与已签名付款头保留在服务端。

工作区 Qwen 任务支持正常三资产负载；故障对照和小时线实验使用脚本规划器。模型 API 费用独立于服务预算。可选的 `MODEL_FEE_RATES_JSON` 按用户提供的费率估算费用，未配置费率的用量保留为未定价。

`npm run agent:check` 是独立接入脚本，固定访问 **4330 端口**，使用前需将应用启动到该端口。它会调用 Qwen 并创建未付款账单；加 `-- --pay` 后另外请求一笔 0.001 测试 USDC 付款。脚本复用并更新 `reports/qwen-wallet-integration-2026-12-01/` 下的检查点。需要保留该归档时，通过网页开展新的演示。

## 6. 可选 Base Sepolia 付款

测试网模式使用 **Base Sepolia（`eip155:84532`）**及测试 USDC 合约 `0x036CbD53842c5426634e7929541eC2318f3dCF7e`。

### 配置买方与商户

```dotenv
X402_ENABLED=true
X402_PRIVATE_KEY=<YOUR_TEST_PAYER_PRIVATE_KEY>
X402_PAY_TO=<YOUR_TEST_MERCHANT_ADDRESS>
X402_RECEIVER_PRIVATE_KEY=<YOUR_TEST_MERCHANT_PRIVATE_KEY>
X402_MERCHANT_URL=http://127.0.0.1:4022
X402_FACILITATOR_URL=https://x402.org/facilitator
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
```

付款人与商户使用不同账户。配套商户使用 `X402_RECEIVER_PRIVATE_KEY` 签发回执，也可通过 `X402_RECEIPT_PRIVATE_KEY` 使用独立签名账户。使用独立账户时，买卖双方需配置匹配的公开 `X402_RECEIPT_SIGNER` 地址。密钥仅保存在本地配置中；`.env` 和 `data/` 已排除在 Git 跟踪范围之外。

向付款钱包领取 Base Sepolia 测试 USDC。普通 `transfer_usdc` 还需要测试 ETH 支付 gas。`npm run live:setup -- --create-wallets` 可补齐缺失的本地钱包配置，不自动领币或付款。

使用默认本地商户地址时，`npm start` 可自动启动配套商户。也可用 `npm run merchant` 独立启动。修改商户端口时，同时设置一致的 `X402_MERCHANT_URL` 和 `X402_MERCHANT_PORT`。在另一个终端执行：

```sh
npm run live:preflight
npm run live:acceptance -- --scenario normal
```

预检检查 facilitator、RPC、余额及商户报价，不执行付款。不加 `--pay` 的验收命令只输出运行计划。

### 签署工作区授权并执行购买

复制 `examples/mandate.example.json` 为 `mandate-input.json`，替换 `payTo` 占位符并核对资源范围、Agent 与限额。示例适用于脚本规划器的三资产任务。通过本地 shell 环境变量 `MANDATE_PRIVATE_KEY` 提供 principal 签名私钥。

```sh
npm run mandate:sign -- mandate-input.json --out signed-mandate.json
npm run live:acceptance -- --mandate signed-mandate.json --scenario normal --out live-local-normal --pay
```

第二条命令实际提交测试网付款：正常三资产任务购买三个单元，共 0.003 测试 USDC，结果写入 `reports/live-local-normal.json`。签名 mandate 也可从工作区支付授权设置导入。未提供文件时，验收脚本可使用 `MANDATE_PRIVATE_KEY` 自动生成本地测试授权，未设置该变量则回退使用付款私钥。

签名撤销命令：

```sh
npm run mandate:revoke -- signed-mandate.json --out revocation.json
```

通过相同授权设置导入。撤销阻止新准入，不撤回已结算转账。分层授权详见 [MANDATE.md](MANDATE.md)。Qwen 对话的会话预算单独设置。

## 7. 实验结果与证据

新生成的本地结果与已有测试网记录分别保存：

| 证据 | 位置 | 记录范围 |
| --- | --- | --- |
| 本地评估 | `feedback:check` 指定目录 | 90 个任务、五次委托、三种注入恢复结果及签名回执样例。 |
| Qwen 账单验收 | [acceptance.json](reports/qwen-wallet-integration-2026-12-01/acceptance.json) | 一笔 0.001 测试 USDC 账单付款，结算及测试账单交付验证通过。 |
| 签名 mandate 正常购买 | [live-acceptance.json](reports/live-acceptance.json) | 三个数据单元交付，三笔付款共 0.003 测试 USDC，独立 RPC 核验通过。 |
| 故障批次及对账 | [初始记录](reports/live-acceptance-faults.json)、[对账记录](reports/live-acceptance-faults-reconciliation.json) | 撤销通过，两笔延迟结算恢复；另外四个场景未完整完成，记录的对账检查点仍有九个待确认授权。 |

运行是否通过取决于场景预期结果及相应记账、授权检查。正确拒绝预算不足的请求，或记录无效交付争议，都可以属于预期结果。90 个任务包括三种策略，完整控制器占 30 个；报告压力场景表排除正常对照后，每种策略统计 27 个运行。

已有测试网记录没有证明 24 根小时线负载或全部故障场景均已完成。本地运行时长反映应用执行过程，不作为通用区块链性能结论。

## 8. 代码与文档索引

| 位置 | 职责 |
| --- | --- |
| `server/engine.js`、`server/mandate.js` | 任务、预留、分层委托、撤销与审计。 |
| `server/adapters.js`、`server/deterministic-scheme.js` | 模型接入、x402 买方及授权持久化。 |
| `server/live-merchant.js`、`server/chain.js` | 商户与缓存、独立链上核验。 |
| `server/delivery-receipt.js`、`schemas/` | 签名交付证据及回执结构。 |
| `server/agent-runtime.js`、`server/payment-service.js` | Qwen 对话、会话预算、账单与付款。 |
| `public/`、`scripts/`、`test/` | 浏览器界面、实验命令与自动化测试。 |
| `data/` | 本地 SQLite 状态、付款授权材料及链上证据。 |
| `fixtures/`、`reports/` | 冻结数据与归档实验记录。 |

详细说明：[mandate 授权](MANDATE.md)、[交付回执](DELIVERY_RECEIPT.md)、[状态流转](STATE.md)、[数据来源](DATA.md)、[Agent 工具](AGENT_TOOLS.md)、[API 与不变量](CONTRACT.md)、[报告归档](reports/README.md)、[测试覆盖](TESTING.md)、[项目结构索引](PROJECT_INVENTORY.md)、[JSON 字段约定](JSON_METADATA.md)。旧日志与带日期报告描述各自版本的观察，上述命令对应当前实现。

### 本地笔记

`local-notes/` 不随仓库发布（已加入 `.gitignore`），只在本机保留，用于团队内部的过程记录：

| 文件 | 内容 |
| --- | --- |
| `DEVLOG.md` | 按时间顺序记录的开发日志：改了什么代码、跑了什么命令、发现了什么问题。 |
| `MERGE.md` | 多人分支合并时的来源说明：哪部分是自研、哪部分是移植、合并时口径有什么变化。 |
| `DIRECTION.md` | 产品方向和设计理念的讨论记录，不是接口文档。 |
| `DESIGN.md` | 前端视觉规范草稿：配色、间距等设计 token。 |
| `TEACHER_FEEDBACK_IMPLEMENTATION.md` | 逐条对照老师反馈意见，记录每一条是否已落实、对应哪处代码、证据强弱。 |

这些文件只是写作过程的痕迹，不影响任何人运行或理解代码；评审代码行为时请以仓库里实际发布的文档（上表）和源码为准。

## 9. 适用范围与常见问题

本项目是本地课程原型，监听 `127.0.0.1`，信任控制器、本地数据库及预设商户签名人。工作区 mandate 在链下执行。当前未包含多用户隔离、生产部署、实时行情或 Swap。模拟商户与控制器共享本地状态，测试网商户使用独立服务。

- **端口占用：**修改 `.env` 中的 `PORT`，重启后使用终端显示的地址。
- **Qwen 没有响应：**检查 API Key、模型及地域端点，修改后重启。
- **测试网未就绪：**先启动商户，运行 `npm run live:preflight` 后再付款。
- **小时线快照不可用：**检查 `fixtures/btc-usd-1h-week.json`；需要小时线时移除 `DATA_MODE=synthetic`。
- **付款结果未知：**检查已有请求，使用恢复或对账，保留原标识和授权。
- **SQLite 实验性提示：**Node.js 可能为内置 SQLite 模块输出此提示，结果以退出码及测试汇总为准。
