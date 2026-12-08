# Qwen 与测试钱包接入验收

日期：2026-12-01（香港时间）。基于 GitHub main `6f2196e` 的本地开发版，未推送。

## English Summary

This report documents acceptance testing of a live Qwen model (`qwen-plus` via the real DashScope API) driving the AgentPay Lab payment flow end to end: wallet lookup, budget check, invoice creation, x402 payment, RPC verification, and merchant receipt lookup. One real payment of 0.001 test USDC was settled on Base Sepolia, with the merchant invoice marked `paid`, the payment marked `settled`, `deliveryConfirmed=true`, and an independent on-chain check returning `verified=true`. Balances moved as expected on both sides, the session reserve returned to zero, and all 145 automated tests passed. The report also records a bug found during acceptance—a legacy natural-language rule incorrectly treated a conditional payment instruction as unauthorized—which was fixed and re-run successfully against the same session and invoice, with regression coverage added. It states the scope limits explicitly: the delivered content is a local test invoice receipt rather than an external good or live market data, and ordinary USDC transfers were not verified on-chain because the paying wallet had no test ETH. The document matters to this repo because it is the evidence record behind the real-payment claim, and it is careful to separate genuine on-chain verification from simulated experiments and to avoid presenting token usage as actual spend.

---



## 结果

真实 Qwen 已通过工具执行：查询钱包 → 查询预算 → 创建账单 → x402 支付 → RPC 核验 → 查询商户收款记录。使用 Base Sepolia 测试 USDC，实际完成一笔 **0.001 USDC** 付款。

| 观测项 | 结果 |
| --- | --- |
| 模型 | qwen-plus，真实百炼 API |
| 付款钱包 | 0x3De1568eE6C3dbB6791B2CBC734ae5E3a0befce8 |
| 收款钱包 | 0xb16AeB673CA2c5b874dfB100f1F00475BBb7f830 |
| 验收会话预算 | 0.001 USDC |
| 实际付款数 / 金额 | 1 笔 / 0.001 USDC |
| 商户账单状态 | paid |
| 付款状态 | settled |
| 数据 + 商户签名 | deliveryConfirmed=true |
| 独立链上核验 | verified=true |
| 最终预留 | 0 |
| 付款钱包余额 | 19.939 → 19.938 测试 USDC |
| 收款钱包余额 | 0.061 → 0.062 测试 USDC |
| 自动测试 | 145 / 145 通过 |

[查看这笔测试网交易](https://sepolia.basescan.org/tx/0x5e763153e402e7044c83a61217951a713dc63f5f1f2fa2f906b067c7cb2129fd)。最终代码再次只读核验了原授权 nonce 与唯一匹配的 USDC Transfer，不再发起付款。

验收会话共记录 11 次模型响应、46105 个 API 返回的总 tokens。这不包括独立连通性检查的 21 tokens。未配置账户单价，未将 token 用量虚构成实付金额。RPC 记录的结算交易 gas 由 facilitator 地址支付，详情在 `acceptance.json` 的 `finalCodeVerification.payment.evidence.networkFee`。

## 验收期间修复的问题

首轮付款指令包含“支付这张单，若结果未知只查询”，旧版自然语言规则跨逗号匹配，误判整句未授权付款。该轮没有生成付款。修复后使用**同一会话、同一张账单**再次执行，付款成功。原始对话和拒绝记录保留在 JSON，不能把前一次模型猜测的“预算门控”当成真实原因。

新增回归覆盖此自然语言指令，以及收据缺失、数据缺失、数据篡改、恢复原签名、并发预算约束、只读查询拒绝支出、原授权 nonce 核验、最终确认过期释放。

## 验证范围

- x402 使用官方客户端、HTTP 402、中间件、facilitator 和真实 Base Sepolia，非本地模拟结算。
- 交付内容是标明用途的本地测试账单回执，不是外部商品，也不是实时行情。
- 普通 USDC 转账工具已经实现，gas 不足拒绝、原交易恢复等由测试夹具验证。付款钱包测试 ETH 为零，因此**未完成普通转账的链上成功验收**。
- 缺失凭证、最终确认过期释放等异常路径此次仅做自动测试，未重新执行真实链故障实验。
- 会话预算与原实验任务 mandate 分开，没有层级委派和跨会话总限额。
- 旧 S 系列仍是模拟实验。本次真实支付验收不改变旧报告的证据等级。

## 文件

- `acceptance.json`：真实模型对话、工具审计、付款、收款单及最终 RPC 核验。
- `tests.log`：145 项测试结果。
- `source-sha256.json`：关键实现文件摘要。
- `../../AGENT_TOOLS.md`：工具和使用方法。

本机访问 `http://127.0.0.1:4330/#agent`，点击“新对话”即可使用默认 0.1 测试 USDC 会话预算。密钥仅在本机 `.env`，未写入报告。
