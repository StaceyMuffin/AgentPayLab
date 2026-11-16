# AgentPay Lab（合并版）

MSBD5017 中期汇报实验台：让 Agent 获取付费的合成市场数据或历史小时 K 线，观察预算预留、支付、重试、撤销和对账。界面为中文，所有实验记录保存在本机 SQLite。

> 本目录以队友的 AgentPay Lab 实验台为基座，吸收了原 Codes 原型的确定性 nonce、链上授权对账、mandate 三层限额、人工干预分类与历史行情负载。老师反馈的逐项落实、代码位置与证据等级见 [TEACHER_FEEDBACK_IMPLEMENTATION.md](TEACHER_FEEDBACK_IMPLEMENTATION.md)；EIP-712 用户签名授权的结构、流程与边界见 [MANDATE.md](MANDATE.md)；来源、口径变化与未移植项见 [MERGE.md](MERGE.md)。数据来源与校验见 [DATA.md](DATA.md)；开发改动、命令与结果记录见 [DEVLOG.md](DEVLOG.md)；实验产物索引见 [reports/README.md](reports/README.md)。

## 配置钱包与 API Key（真实模式才需要）

默认模拟模式不需要任何密钥。只有使用 Base Sepolia 真实付款或真实 LLM 时，才需要本机 `.env`。**`.env` 已被 gitignore，禁止提交；不要把私钥或 API key 写进代码、文档或报告。**

```sh
cp .env.example .env
```

### 1. 测试钱包（Base Sepolia）

只使用测试网和测试 USDC，不要放真实资金。

```dotenv
X402_ENABLED=true
X402_PRIVATE_KEY=<YOUR_PAYER_PRIVATE_KEY>
X402_PAY_TO=<YOUR_PAY_TO_ADDRESS>
# 可选：仅 setup/本地商户使用
X402_RECEIVER_PRIVATE_KEY=<YOUR_RECEIVER_PRIVATE_KEY>
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
X402_FACILITATOR_URL=https://x402.org/facilitator
X402_MERCHANT_URL=http://127.0.0.1:4022
```

- 付款钱包：`X402_PRIVATE_KEY`；收款地址：`X402_PAY_TO`。
- 没有测试钱包时，可运行 `npm run live:setup -- --create-wallets`，只补齐缺失配置。
- 给付款钱包领取 Base Sepolia 测试 USDC（[Circle faucet](https://faucet.circle.com/)）。
- 配置后先跑只读预检：`npm run live:preflight`。预检不会签名或付款。

### 2. LLM API Key（可选）

不配置时使用脚本规划器，所有实验和 93 项测试仍可运行。

```dotenv
DASHSCOPE_API_KEY=<YOUR_API_KEY>
DASHSCOPE_MODEL=qwen-plus
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
```

也支持 OpenAI 兼容端点；key 与 endpoint 必须属于同一服务/地域。

### 3. 提交前安全检查

```sh
npm run secrets:check      # 扫描公开文件中的钱包地址、交易哈希、私钥和 API key
npm run sanitize           # 把真实地址/哈希/密钥替换为占位符；原始副本备份到 data/
npm run hooks:install      # 启用 .githooks 的 pre-commit / pre-push 检查
```

公开仓库中的真实链上证据会使用 `<PAYER_ADDRESS>`、`<PAY_TO_ADDRESS>`、`<TX_HASH_REDACTED>` 等占位符；原始值只保留在本地 `data/` 和备份中。

## 启动

需要 Node.js 22.13 或更新版本（推荐 Node.js 22 LTS）。在项目目录执行：

```sh
npm install
npm start
```

打开 **http://127.0.0.1:4317**。这次交付已安装依赖，也可双击同目录的 **启动实验台.command**。按 Control+C 停止。默认模拟模式不需要模型密钥、钱包或外部服务。配置测试网后，启动器会同时启动本地付费商户；启动本身不创建钱包、不领取代币、不发送付款。重启后历史任务仍在。

```sh
npm test          # 99 项：签名授权、控制器、接入层、HTTP、统计与链上对账
npm run test:log    # 同上，并把完整输出写入 reports/test.log
npm run benchmark   # 六个场景 × 三种策略，一次确定性运行
npm run benchmark -- --repeat 20 --fault-rate 0.3 --seed 7
                    # 20 次重复 + 种子化故障；输出 benchmark-repeated.json 与 summary
npm run benchmark:hours -- --repeat 10 --fault-rate 0.2
```

默认写入 `reports/benchmark.json` 与 `reports/benchmark.csv`；重复模式写入 `reports/benchmark-repeated.json`、`benchmark-repeated.csv` 和 `benchmark-repeated-summary.csv`。summary 含每个场景/策略的均值、样本标准差、最小值、最大值和 95% 正态近似区间。`--fault-rate` 用 unit ID 的稳定哈希决定故障位置，同一 `--seed` 下各策略看到相同故障，便于公平对照；默认不启用时保留原来的固定注入位置。

## 当前可以做什么

- 输入分析任务，选择 BTC、ETH、SOL 合成数据，设置数据服务预算。
- 执行正常流程、付款后丢失响应、付款后超时、重复提交、并发请求、在途撤销六种场景。
- 比较逐次付款、仅幂等、完整任务控制器三种策略。
- 查看预算分配、请求状态、支付流水、事件时间线和分析结果。
- 手动撤销、执行对账、恢复已有未知付款、核验已知交易的链上 Transfer，导出任务 JSON 或指标 CSV。
- 导入用户离线签署的 EIP-712 AgentMandate；把 principal、Agent、资源、收款人、网络、资产、三层限额、有效期和撤销 epoch 绑定到任务、请求与付款。
- 配置后通过官方 x402 SDK 在 Base Sepolia 购买同一份合成数据；正常场景可由真实百炼 LLM 调用受控工具。

## EIP-712 用户授权

默认模拟对照仍可使用界面中明确标注的“本地实验授权（未签名）”。Base Sepolia 任务现在强制要求已验证的用户签名授权，不会再用 `local-user` / `local-agent` 占位身份执行真实测试网付款。

复制 `examples/mandate-input.example.json` 并离线签名：

```sh
MANDATE_PRIVATE_KEY=0x... npm run mandate:sign -- examples/mandate-input.example.json --out signed-mandate.json
```

在“高级设置 → 支付授权”导入 JSON 后即可选择。撤销使用同一 principal 私钥：

```sh
MANDATE_PRIVATE_KEY=0x... npm run mandate:revoke -- signed-mandate.json --out revocation.json
```

撤销 JSON 可从同一入口导入。私钥只通过本地环境变量进入离线 CLI，不上传给实验台；完整字段、测试网配置、API 和安全边界见 [MANDATE.md](MANDATE.md)。

## 演示与真实接入的区别

| 项目 | 默认演示 | 可配置接入 |
| --- | --- | --- |
| Agent | 明确标注的脚本规划器 | 阿里云百炼 Qwen 工具调用 |
| 市场数据 | 3 资产：合成快照；24 小时线：Binance 历史快照（冻结） | 同一份固定数据 |
| 支付 | 本地商户模拟账本 | 官方 x402 SDK + Base Sepolia 测试 USDC |
| 故障实验 | 六个场景，可复现 | 脚本 + 完整控制器支持六个场景；真实 LLM 仅正常场景 |
| 预算/幂等/审计 | 本地真实运行的控制器 | 同一控制器包裹真实付费工具 |

**默认模拟结算没有访问区块链，也没有执行 x402 HTTP 付款握手。**选择 Base Sepolia 后，系统先验证 EIP-712 用户 mandate，再由同一任务控制器实际执行 API 请求 → HTTP 402 报价 → 校验与签名 → 携授权重试 → facilitator 结算 → 数据交付。缺少签名授权或测试网配置时入口不可用，不会悄悄降级。三策略对照仍只使用模拟结算，测试网只开放完整控制器。

**数据源。** 3 资产是 `server/data.js` 写死的合成快照；24 根小时线是 Binance BTCUSDT 1h 的真实历史快照（168 根，校验和固定），运行时不再联网。原始 URL、抓取时间、哈希与校验命令见 [DATA.md](DATA.md)。

2026-11-16 合并版已完成两笔真实 Base Sepolia 任务：一笔脚本规划器、一笔百炼 `qwen-plus`，各 0.001 测试 USDC，均通过独立 RPC Transfer 核验；自动测试 93 项通过。任务 ID、交易与边界见 `reports/merged-live-acceptance.json` 和 `reports/merged-live-llm-acceptance.json`。

## 五分钟汇报路线

1. **正常流程**：选任务控制器、预算 `0.005 USDC`。说明每份数据 `0.001 USDC`，观察三个数据结果和付款。
2. **核心故障**：选付款后响应丢失，运行三策略对照。查看重复付款数量、客户端/商户账差以及完成的资产数量。不要只看任务是否显示成功。
3. **并发预算**：预算改为 `0.002 USDC`，同时请求三份数据。完整控制器只能买两份，这是预算不足导致的部分完成；对照策略可能超支完成。汇报时同时展示这两个事实。
4. **在途撤销**：运行自动撤销场景。撤销前获准的付款可以在撤销后结算；完整控制器应拒绝撤销后的新请求。不要把晚到账一概算作撤销失败。
5. **证据**：打开支付流水和事件记录，导出任务；对有账差的对照任务点“对账”，说明对账修正记账，不能撤销已经发生的重复付款。

以上三策略对照使用模拟结算。测试网演示另选“Base Sepolia + 任务控制器”：先做一资产正常支付，再用脚本执行付款后响应丢失，观察同一授权恢复且没有新付款，最后执行链上核验。测试网每份新数据会实际消耗 0.001 测试 USDC。

## 复用与自研边界

| 复用 | 本项目实现 |
| --- | --- |
| `@x402/core`、`@x402/fetch`、`@x402/express`、`@x402/evm`、payment-identifier 扩展 | 任务与逻辑请求标识、预算事务、撤销截止点、状态机、应用对账 |
| viem 的 EVM 签名与客户端 | 受信工具边界、HTTP 响应故障注入、原授权恢复、Transfer 日志核验 |
| 百炼的 OpenAI 兼容 Chat Completions 工具调用接口 | 任务提示、资产白名单、工具执行、结果归集 |
| Base Sepolia、现有测试 USDC、公共 facilitator | 三策略实验编排、指标计算、可视化与导出 |

SDK 负责协议级支付，不会自动证明应用层任务预算可靠。实验的对照策略是本项目的应用策略，不代表 x402 协议本身没有重放保护或现成的幂等能力。

```mermaid
flowchart LR
  UI[中文实验台] --> API[本地任务 API]
  API --> Agent[脚本规划器 / LLM]
  Agent --> Tool[受信 get_market_data 工具]
  Tool --> Controller[预算 · 幂等 · 撤销]
  Controller --> Sim[模拟商户账本 + 故障注入]
  Controller --> X402[官方 x402 客户端]
  X402 --> Merchant[x402 付费数据服务]
  Merchant --> Facilitator[Facilitator]
  Facilitator --> Base[Base Sepolia]
  API --> Ledger[SQLite 审计 / 指标]
```

## 金额与可靠性定义

所有金额使用整数 **micro-USDC**，1 USDC = 1,000,000 micro-USDC。一次数据服务为 1,000 micro-USDC。界面预算仅包含数据 API 服务费；模型调用费、网络 gas、交易本金不计入，也不假装已测量。

- **完整控制器**：在 SQLite `BEGIN IMMEDIATE` 事务中检查 `spent + reserved + price <= budget` 并预留；逻辑请求按 task + asset + snapshot 固定，同一请求复用已付款结果。
- **逐次付款**：每次尝试按单笔限额付费，没有任务总额约束或业务请求幂等。预算配置在此策略中仅是单笔限额和评估基准；这是明确放宽授权的对照实验。
- **仅幂等**：复用同一逻辑请求的付款；仍无任务总额和撤销控制。
- **未知结果**：付款成功与数据送达是不同事实。不能因超时就释放预算或重新创建签名。进程重启时，未完成任务标记中断，保留未知预留。
- **测试网恢复**：每个请求最多自动恢复一次；随后可手动恢复已有未知请求。始终复用原签名、付款标识、准入记录和预算预留。没有原授权时保持未知，不生成新签名。手动恢复不创建新请求、不重新调用 LLM，汇总已取回的数据；撤销前已获准的请求仍可恢复。
- **故障边界**：测试网的响应丢失/付款后超时在真实 HTTP 结算响应到达后、买方接受回执和数据前丢弃响应，故障标记持久化且只注入一次。“超时”是受控响应丢弃，不是自然超时、慢链或链上延迟测量。
- **撤销**：在受信执行器中的新请求准入截止点。撤销前已获准的付款允许完成；不是撤销已经转账的 USDC，也不是链上签名撤销协议。
- **对账与核验**：模拟实验对照商户付款表和客户端收据。测试网对账只补齐本地已知回执；另有 RPC 核验检查已知交易是否在 Base Sepolia 成功，且测试 USDC 的 Transfer 唯一匹配付款人、收款人和金额。核验不发现未知交易、不证明未知付款不存在，也不等于恢复商户 pending 状态。

重复付款 = 同一逻辑请求多出的付款笔数；超支 = max(记录的付款总额 − 任务预算, 0)；任务完成度 = 获得的数据资产数 / 要求的资产数。模拟模式记录商户账本，测试网指标只覆盖本地已知回执，因此零账差/零超支不能排除未知付款。`lateSettlements` 在测试网按客户端收到并记录回执的时间统计，不是链上实际结算时间；应与撤销后的新准入分开解释。人工干预统计手动对账及手动恢复；自动重试不算。延迟是本机任务时长，不代表链上性能。

## 可选模型与测试网配置

首次安装时可复制 `.env.example` 为 `.env`，已有配置不要覆盖。只在本机填写，私钥或 API key 不发送到聊天、不提交 Git。修改后重启服务。

```dotenv
DASHSCOPE_API_KEY=你的百炼API密钥
DASHSCOPE_MODEL=qwen-plus
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
```

默认使用北京地域的 `qwen-plus`。模型必须支持百炼 Chat Completions 的 Function Calling。API Key 与地址必须属于同一地域；新加坡可使用 `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`。也支持百炼控制台提供的业务空间专属地址，例如 `https://你的业务空间ID.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，请填写真实 ID。[百炼官方接入说明](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope)

填写后重启 `npm start`，在「接入说明」刷新配置，再在「执行方式」选择「阿里云百炼 / Qwen」。请求发往百炼；复用 `openai` npm 包只是因为接口格式兼容，并不调用 OpenAI 服务。LLM 只拿到资产选择工具，不拿到私钥、任意付款函数或修改预算的能力。模型计费独立于实验的数据预算。

测试网使用专门且不同的付款、收款地址。明确需要创建本项目测试钱包时执行以下命令；它只补齐缺失配置，将密钥保存在本机 `.env`（权限 0600），只输出公钥地址，不自动领币或付款：

```sh
npm run live:setup -- --create-wallets
```

也可在 `.env` 中配置已有的专用测试钱包：

```dotenv
X402_ENABLED=true
X402_PRIVATE_KEY=0x开头的测试钱包私钥
X402_PAY_TO=0x开头的测试网收款地址
X402_MERCHANT_URL=http://127.0.0.1:4022
X402_FACILITATOR_URL=https://x402.org/facilitator
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
```

> 本仓库当前 `.env` 已配置项目测试钱包：付款 `0x15d312e112a882dF8c5DD6409A85476c6A2726b8`，收款 `0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC`。余额与就绪状态以 `npm run live:preflight` 为准。

给付款钱包领取 Base Sepolia 测试 USDC（见 [Circle faucet](https://faucet.circle.com/)），然后运行 `npm start`。如需独立运行商户，仍可使用 `npm run merchant`。商户启动会查询 facilitator 能力，需要联网。测试 USDC 合约固定为 `0x036CbD53842c5426634e7929541eC2318f3dCF7e`，网络固定 `eip155:84532`。

```sh
npm run live:preflight       # 只读检查 facilitator、RPC/测试 USDC 余额、商户 402 报价
npm run live:check           # 仅检查本地配置
npm run live:check -- --pay  # 明确执行一笔 0.001 测试 USDC 的基础验收
npm run live:acceptance      # 试运行六个真链场景，不付款
npm run live:acceptance -- --pay           # 六个场景，预计约 0.015 测试 USDC
npm run live:acceptance -- --hours --pay   # 24 根小时线，预计约 0.24 测试 USDC
npm run scan:transfers -- --from-block <N> --to-block <M>
```

预检不会签名或付款。“已配置”不等于“已连通”。基础验收默认 ID 为 `manual-smoke-v1`，再次执行复用原结果/授权；仅明确开始新实验时使用 `--id 新标识`，未知结果不能靠换 ID 解决。买方签名、商户转发、facilitator 发起结算；RPC 用于余额预检及独立 Transfer 核验。

真实授权保存在 `data/live-authorizations.sqlite`，商户回执及结果缓存在 `data/live-merchant.sqlite`，链上核验证据保存在 `data/chain-evidence/`。授权绑定任务、资源、付款人、收款人、网络和金额；事件只记录签名摘要。已持久化的商户成功结果支持同授权取回。商户 `pending` 行现在可以调用 `POST /reconcile`（或 `reconcilePending()`）：系统用确定性 nonce 读取链上授权状态，验证对应 Transfer 后补写回执；缺少 payer/nonce 的行仍 fail-closed。控制器对账同样会探测未知请求的链上授权，并记录 `onchain_settlement_discovered`；结算已知但数据未交付时不会释放预留。

2026-11-16 合并版已用当前钱包完成两笔 BTC 正常任务验收（脚本与 Qwen 各 0.001 测试 USDC），交易 `0xe505df7f…c5ebd` 与 `0xdba31964…41c7`；结构化记录见 `reports/merged-live-acceptance.json` 与 `reports/merged-live-llm-acceptance.json`。仅覆盖正常路径；故障场景与 24 根小时线用 `npm run live:acceptance -- --pay` 执行。

## 代码与后续分工

- **YANG Mengfei**：`server/engine.js`、`test/engine.test.js`，重点审查预算与撤销不变量。
- **XIAO Yushan**：`server/adapters.js`、`server/live-merchant.js`，配置测试钱包、跑通测试网并保存链上回执。
- **LOU Tianhao**：`public/`、`scripts/benchmark.js`、汇报路线，配置真实模型、复核实验结果与讲解。

原始 proposal 和老师反馈在上级目录，未修改。

## 当前边界

本地单机课程原型，绑定 127.0.0.1；信任执行器、持久化存储及预设商户，没有多用户身份、生产部署、真实行情、Swap 或链上委托合约。模拟商户与控制器仍在同一数据库/进程；真实 x402 商户使用独立服务与数据库。已付款结果恢复不覆盖所有崩溃窗口、未知交易发现或链重组。自动测试的 facilitator 是替身；实际测试网验收和模拟实验必须分别报告。

参考：[x402 买方](https://docs.x402.org/getting-started/quickstart-for-buyers)、[卖方](https://docs.x402.org/getting-started/quickstart-for-sellers)、[payment-identifier](https://docs.x402.org/extensions/payment-identifier)、[百炼工具调用](https://help.aliyun.com/zh/model-studio/qwen-function-calling)、[Base 网络](https://docs.base.org/get-started/connect-to-base)。
