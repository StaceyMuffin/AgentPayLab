# EIP-712 Agent 支付授权

## English Summary

This document specifies `AgentMandate`, an EIP-712 structured-data authorization layer built on top of x402 for the AgentPay Lab project. While x402 handles the quoting, authorization, and settlement of a single paid HTTP request, it does not express which user permits which agent to spend how much, on what resources, or under what constraints; `AgentMandate` closes that gap by requiring the user to offline-sign a structured payload naming the principal, the authorized agent, the allowed resources (by hash), the payment recipient, network and asset, and spending limits (per-call, per-task, and daily caps), plus a validity window, nonce, and revocation epoch. A local controller validates this signed mandate — checking existence, expiry, revocation status, epoch, and resource/amount scope — before admitting any agent request into budget reservation and x402 payment; the mandate signature itself never moves funds, since actual on-chain transfers are separately authorized via EIP-3009 by a dedicated payer wallet. The document also covers the CLI tooling for offline signing, import, and signed revocation, the public API for registering and reading mandates, the test coverage validating these flows, and explicitly lists unimplemented capabilities (e.g., wallet-based interactive signing, on-chain mandate registries, multi-device revocation sharing). A later addition (v2, 2026-12-04) extends the scheme with hierarchical/delegated mandates, letting a parent mandate allocate bounded sub-budgets to delegate principals while enforcing chain-wide validity, revocation, and cumulative spending checks.

---

## 1. 解决的问题

x402 负责一次 HTTP 付费请求的报价、支付授权和结算，但不会替项目定义“哪个用户允许哪个 Agent 在什么范围内花多少钱”。本项目在 x402 外增加 `AgentMandate`：用户离线签署一份 EIP-712 结构化授权，控制器验证后才允许 Agent 的数据请求进入预算预留与 x402 支付。

该层回答四个可审计问题：

1. 谁授权：`principal`；
2. 授权谁：`agentId`；
3. 允许买什么、付给谁、在哪个网络和用什么资产：资源哈希、`payTo`、`network`、`asset`；
4. 最多花多少、何时有效、如何撤销：单次/任务/每日上限、有效期、nonce 和 revocation epoch。

请求、支付授权、任务和撤销的状态流转见 [STATE.md](STATE.md)。

## 2. EIP-712 数据结构

固定 domain：

```json
{ "name": "AgentPay Lab", "version": "1", "chainId": 84532 }
```

`AgentMandate` 字段：

| 字段 | 作用 |
| --- | --- |
| `mandateId` | 本地 registry 中的稳定授权标识 |
| `principal` | 用户 EVM 地址；必须与签名恢复地址一致 |
| `agentId` | `agentpay:scripted`、`agentpay:bailian` 或 `agentpay:openai` |
| `allowedResourcesHash` | 排序、去重后的精确资源列表的 Keccak-256 |
| `payTo` | 唯一允许的收款地址 |
| `network` | `eip155:84532` 或仅供模拟的 `agentpay:simulated` |
| `asset` | Base Sepolia 测试 USDC 地址或 `simulated:USDC` |
| `perCallCapMicros` | 单次请求上限，单位为 1e-6 USDC |
| `taskCapMicros` | 单任务累计上限 |
| `dailyCapMicros` | 同一 mandate 跨任务 UTC 日累计上限 |
| `validAfter` / `validBefore` | Unix 秒有效窗口 |
| `nonce` | principal 下不可复用的 bytes32 |
| `revocationEpoch` | 撤销版本；签名撤销必须递增 |

资源列表不只保存在 JSON 中，还必须与签名内的 `allowedResourcesHash` 一致。目前采用精确资源名，例如 `market-data/BTC`、`market-data/ETH`、`market-data/SOL` 和 `market-data/hour/144`。

## 3. 执行与持久化

1. `POST /api/mandates` 验证 EIP-712 签名、资源哈希、有效期和 nonce 唯一性，然后写入 SQLite registry。
2. 创建任务时检查 Agent、资源、网络、资产、收款人、单次上限和任务上限；Base Sepolia 不接受未签名授权。
3. 每次预算准入时再次检查授权是否存在、是否过期、是否被撤销、epoch 是否变化、资源和金额是否仍在范围内。
4. 签名 mandate 只允许完整任务控制器执行，不能选择 baseline/idempotent 绕开预算、幂等或撤销。三策略弱对照继续使用明确标记的本地未签名模拟授权。
5. `mandateHash`、`principal`、`agentId` 和 `mandateEpoch` 会复制到 task、request 和 payment 记录，导出任务 JSON 时可以逐层核对。

签名只授权控制器准入，不直接移动 USDC。真正的测试网支付仍由受控 x402 payer 钱包按单次报价签署 EIP-3009 授权；principal 与 payer 可以是不同地址，这正是“用户委托 Agent/执行器支付”的边界。

## 4. 离线签名与导入

不要把用户私钥提交给服务器、浏览器表单或 JSON 文件。复制并修改 `examples/mandate-input.example.json`，然后通过环境变量调用本地签名工具：

```sh
MANDATE_PRIVATE_KEY=0x... npm run mandate:sign -- examples/mandate-input.example.json --out signed-mandate.json
```

在实验台“高级设置 → 支付授权”中导入生成的 JSON。也可以调用：

```sh
curl -X POST http://127.0.0.1:4317/api/mandates \
  -H 'Content-Type: application/json' \
  --data-binary @signed-mandate.json
```

示例文件默认用于本地模拟。测试网文件必须改为：

- `network`: `eip155:84532`
- `asset`: `0x036CbD53842c5426634e7929541eC2318f3dCF7e`
- `payTo`: 与本机 `X402_PAY_TO` 完全相同
- `agentId`: 与选择的 Agent 模式一致

## 5. 签名撤销

撤销不是删除数据库行，也不能撤回已经结算的链上转账。用户用同一个 principal 私钥签署 `RevokeMandate`：

```sh
MANDATE_PRIVATE_KEY=0x... npm run mandate:revoke -- signed-mandate.json --out revocation.json
```

将 `revocation.json` 导入同一个 UI 文件入口，或提交：

```sh
curl -X POST http://127.0.0.1:4317/api/mandates/MANDATE_ID/revoke \
  -H 'Content-Type: application/json' \
  --data-binary @revocation.json
```

服务器验证 principal、mandate ID、原 nonce、递增 epoch、签名和五分钟时钟窗口。撤销后：

- 所有引用该 mandate 的任务都会拒绝新的付款准入；
- 撤销前已获准或已提交的付款仍可能完成；
- 已经结算但响应丢失的请求仍可复用原支付授权取回数据，不生成新授权。

## 6. API

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/api/mandates` | 列出已验证授权的公开字段 |
| `POST` | `/api/mandates` | 验证并登记签名授权 |
| `GET` | `/api/mandates/:id` | 读取单个授权状态 |
| `POST` | `/api/mandates/:id/revoke` | 验证并登记签名撤销 |

API 和任务状态不会返回用户私钥。签名本身保存在本机 registry，但不进入任务事件和前端公开状态；事件只显示 mandate hash 与公开身份。

## 7. 已验证与当前边界

`test/mandate.test.js` 覆盖：有效签名、字段篡改、资源清单篡改、错误 signer、资源/预算越权、未来生效、测试网强制签名、签名撤销、伪造撤销和数据库重启。现有 x402、恢复、预算和对照实验回归测试继续运行。

当前没有实现：

- MetaMask / WalletConnect 交互式签名；
- 智能合约或链上 mandate registry；
- ERC-1271 合约钱包签名；
- 多设备共享撤销状态；
- principal 直接保管或暴露 x402 payer 私钥。

因此准确表述是“用户签名 + 本地可信控制器 registry”，不能称为链上授权合约。


## 分层授权 v2（2026-12-04）

在原 AgentMandate 字段之后按顺序增加签名字段 version（uint32，值 2）、delegate（address）、parentId（string）、parentHash（bytes32）。根授权 parentId 为空字符串，parentHash 为零 bytes32。子授权 principal 必须等于父授权 delegate，parentHash 必须等于已登记父授权摘要。使用原 mandate:sign CLI，在输入中提供这些字段，再通过工作台导入或 POST /api/mandates 登记。

v2 taskCapMicros 同时作为该授权整个生命周期内的累计额度，覆盖多个任务和下级支出。对子级的额度分配固定占用父级可分配空间，撤销后仍保留这部分分配。父级直接使用的支出与预留加上分配总额不能超过其额度。预算视图中的 allocatedMicros 与子树 spentMicros/reservedMicros 分栏展示，子级支出只汇总一次。单层 v1 保留原有单任务和每日限额语义。

每次付款准入检查完整授权链的有效期、撤销状态和每日累计额度，叶授权还检查生命周期额度。共享额度被在途付款占用时等待预算，定时对账重新检查候补。撤销阻止后续准入，在途付款继续结算或按原授权恢复。每日累计按现有 UTC 任务创建日口径计费，跨日的候补任务要求重新创建。

第一版接入实验工作台受信 scripted/bailian/openai 任务入口，通过 mandate ID 区分子级额度，agentId 继续绑定执行器类型。GET /api/mandates 返回父子绑定及累计预算，任务查询和 JSON 导出包含 authorization.chain。现有 Qwen 自由对话仍使用会话预算。

从 codes/ 执行 npm run feedback:check，将可导入的测试授权和验收材料写入父目录的 final-presentation 文件夹。示例私钥仅用于本地测试，验收脚本不发送链上付款。运行 npm test 可验证并发限额、撤销、HTTP 导入、重启及安全释放。
