# Qwen Agent 与测试钱包

## English Summary

This document describes how the Qwen agent integration and its test wallets work in AgentPay Lab, covering the runtime entry points (the agent, workspace, compare, and connections views), the Node.js version requirement, and the local-only ports used by the app and merchant. It lists every tool the model can call, marking which ones can spend test USDC — notably `pay_invoice` (HTTP 402 quote, atomic reservation, EIP-3009 signature, facilitator settlement) and `transfer_usdc` — and explains that tools requiring signatures or private keys are executed by a local executor after parameter validation, never by the model itself. It documents the per-session default budget of 0.1 test USDC, which only the user can raise through the UI or local API, and distinguishes ordinary ERC-20 transfers from the x402 path. It then sets out the reliability and audit boundaries: one payment per invoice, persisted message-request deduplication, separate handling of failures versus unknown outcomes, the distinction between `settled`, `verified`, and `deliveryConfirmed`, evidence-bound offer-receipt and delivery signatures, and a read-only reconciliation job that releases reservations only when expiry and final confirmation prove non-use. It closes with the automated test coverage, the acceptance record under `reports/qwen-wallet-integration-2026-12-01/`, the `npm run agent:check` verification flow (which calls the real model and only pays when `-- --pay` is passed), and the rule that secrets stay in a `0600` `.env` and that `data/` must never be uploaded.

---

此版本基于 GitHub `main` 的 `6f2196ec69a9a5d7e0cbcba7295e0143272871a4` 开发。旧版项目已有的百炼配置和测试钱包已复用到当前项目的本机 `.env`，没有导入旧版数据库。开发改动和验收资料目前保存在本地。

## 启动与入口

需要 Node.js 22.13 或更新版本，在 `codes` 目录运行 `npm start`。本机配置使用端口 4330，商户使用端口 4033，均只监听 127.0.0.1。缺少配置时不会用模拟模型伪装成 Qwen。

- `/#agent`：自由多轮对话、预算、付款/收款钱包余额、账单和工具执行记录。
- `/#workspace`：原有固定数据任务。Qwen 的行情工具仍是固定合成数据，不是实时行情。
- `/#compare`：原有脚本与模拟结算对照。接入真实模型不会把已完成的 S 系列转换成链上实验。
- `/#connections`：配置与只读测试网预检。

Qwen 的 Function Calling 使用百炼官方兼容接口，返回工具调用后由本地执行器验证参数、执行工具并回传结果。参考[阿里云官方文档](https://www.alibabacloud.com/help/en/model-studio/qwen-function-calling)。模型不接触钱包私钥或签名授权头。

## 工具

| 工具 | 功能 | 是否可能支出 USDC |
| --- | --- | --- |
| `get_wallet_balances` | RPC 查询付款、收款钱包的测试 USDC 与 ETH | 否 |
| `get_budget` | 当前会话的上限、已花费、预留 | 否 |
| `list_services` | 查看本地示例服务 | 否 |
| `create_invoice` | 为配置的收款钱包创建固定金额账单 | 否 |
| `list_invoices` / `get_invoice` | 查询本应用商户账单和收款状态 | 否 |
| `pay_invoice` | HTTP 402 报价、原子预留、EIP-3009 签名、facilitator 结算 | 是 |
| `list_payments` / `get_payment` | 查询本应用付款记录 | 否 |
| `recover_payment` | 仅重用原授权或原始交易，不创建新授权 | 可能完成原支出 |
| `verify_payment` | RPC 核验原交易、Transfer，以及 x402 原授权 nonce | 否 |
| `reconcile_payment` | 只读最终确认对账；确定过期未用后释放预留 | 否 |
| `transfer_usdc` | 向用户明确提供的地址发送普通 ERC-20 转账 | 是，另需测试 ETH gas |

预算默认为每个会话 0.1 测试 USDC。只能由用户通过界面或本机 API 修改，模型没有提高预算的工具。多个会话拥有各自预算，尚无跨会话用户总额上限或层级预算委派。

普通转账与 x402 是两条不同路径。普通转账使用付款钱包的测试 ETH；x402 本次验收由 facilitator 提交结算，付款钱包 ETH 为零也成功。账单交付是明确标注的测试回执，不代表外部商品服务交付。

## 直接可以说的话

1. “查询付款钱包和收款钱包余额，以及当前会话预算，不要付款。”
2. “创建一张 0.001 USDC 的收款单，标题是课堂演示。只创建，不付款。”
3. “支付刚才的收款单，然后核验这笔交易，再查询这张收款单。”
4. “列出本应用的付款记录和收款单，说明哪些已核验，哪些还待确认。”
5. “对账付款 pay-…，如果无法确认就保留预留，不要重新付款。”
6. “向 0x… 转账 0.001 测试 USDC。”需要明确地址、足够 USDC 和测试 ETH。

## 可靠性和审计边界

- 同一账单只能形成一笔付款。消息请求 ID 持久化去重；本轮相同工具操作复用结果。
- 支付失败、未提交与结果未知分开处理。保存原签名后，不因 HTTP 超时推断未扣款。
- `settled` 是已记录结算，`verified` 是独立 RPC 核验，`deliveryConfirmed` 是数据和商户签名两项都通过。链上核验不能代替交付验证。
- 账单使用既有官方 EIP-712 `offer-receipt` 和项目 `agentpay.delivery.v1` 数据哈希签名，绑定订单资源、付款 ID、交易、双方、币种和金额。缺少或篡改证据时保留支出并标记争议。
- 只读后台对账每 15 秒检查未知付款。授权已过期且最终确认区块证明未用，才释放预留；RPC 不可用、上下文不全、无法找到匹配交易时继续预留。历史链扫描有窗口上限，不承诺覆盖所有崩溃与链重组。
- 新对话采用本机用户设置的会话预算，不等同于实验工作台的 EIP-712 mandate。实验工作台原有签名授权要求保留。
- Qwen 用量记录在会话审计的 `model_usage` 事件中；没有账户单价时金额标为未定价。链上核验记录 RPC gas 证据。USDC 预算不包含模型费用与 ETH gas。
- “收款记录”只涵盖本应用的账单，不是全钱包历史。直接转入钱包的 USDC 可在余额看到，但不会凭空生成一张已支付账单。
- 创建账单不会主动向外部用户收钱。当前是本机商户，未实现面向公网的收款页面、退款或 Swap。

## 本次验证

自动测试覆盖预算、并发、重复消息、只读请求禁止付款、原授权恢复、普通转账 gas 不足、账单双证据与最终确认释放。真实验收记录见 `reports/qwen-wallet-integration-2026-12-01/`。

`npm run agent:check` 查询配置、通过 Qwen 查询钱包并创建一个未支付测试账单。它会调用真实模型，可能产生 token 费用。显式加 `-- --pay` 才执行一次上限 0.001 测试 USDC 的 x402 验收。脚本保存会话/订单检查点，重复执行复用该验收记录，不批量支付。

密钥仅保存在 `.env`，文件权限 0600。`data/` 保存本地私密授权日志与会话，禁止上传。收款私钥用于签发商户收据，不会提供给大模型。
