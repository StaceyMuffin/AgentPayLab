# x402 数据交付收据 v1

## English Summary

This document specifies the AgentPay Lab delivery receipt format (v1), which ties a paid x402 API call to the actual response data the buyer receives. It defines two evidence objects returned by the merchant in the `PAYMENT-RESPONSE` `extensions` field: the standard `offer-receipt` receipt, an EIP-712 signature proving the merchant accepted the given resource, payer, network and transaction, and the project-specific `agentpay.delivery.v1` receipt, which additionally binds that payment to the returned payload. The binding fields are listed with their EIP-712 types and JSON encodings, with the data bound by an RFC 8785 canonicalization plus SHA-256 digest and signed under the `AgentPay Delivery` domain on Base Sepolia (`eip155:84532`). The document also describes how the buyer validates the structure, both signatures and the request binding before any data is admitted into the agent context, and notes that budget charging and release are handled by separate on-chain reconciliation. A final section documents the offline verifier, the independent merchant signing example and interoperability tests that confirm a receipt is both independently producible and independently checkable.

---

商户在 `PAYMENT-RESPONSE` 的 `extensions` 中返回两份证据。标准 `offer-receipt` 扩展中的 `info.receipt` 使用 x402 的 EIP-712 签名格式，证明已配置的商户接受了指定资源、付款人、网络和交易。项目扩展 `agentpay.delivery.v1` 中的 `info.receipt` 进一步把该笔付款与返回数据绑定。HTTP 402 报价的 `extensions["agentpay.delivery.v1"].info.signer` 声明商户签名地址，买方与本地受信地址比对后才签发新付款。

## 商户数据绑定字段

对 HTTP JSON 响应中的 `data` 值单独做 RFC 8785 规范化，再计算 SHA-256。摘要使用带 `0x` 前缀的小写十六进制。商户使用 EIP-712 域 `{ name: "AgentPay Delivery", version: "1", chainId: 84532 }` 和主类型 `Delivery` 对下表字段按顺序签名。Base Sepolia 的网络标识固定为 `eip155:84532`。

| 字段 | EIP-712 类型 | JSON 表示 |
| --- | --- | --- |
| `schema` | string | `agentpay.delivery.v1` |
| `paymentId` | string | x402 `payment-identifier` 的 ID |
| `transaction` | bytes32 | 小写交易哈希 |
| `resourceUrl` | string | 已报价的完整资源 URL |
| `payer` | address | 小写付款钱包地址 |
| `payTo` | address | 小写收款钱包地址 |
| `asset` | address | 小写 USDC 合约地址 |
| `amountMicros` | uint256 | 十进制整数字符串，单位为 USDC 微单位 |
| `dataHash` | bytes32 | 返回的 `data` 的 SHA-256 摘要 |

`info.receipt` 包含以上字段及 `signature`。买方验证返回数据的结构和快照标识、两份签名及其请求绑定。任何一项缺失或冲突时，任务记录交付争议。只有全部通过，数据才进入 Agent 上下文和任务输出。收据和已确认的付款可从任务 JSON 导出。

任务预算的扣费和释放由独立链上对账处理。商户签名收据证明付款被商户接受，最终确认的链上交易证明资金实际到账。


## 独立验证与互操作样例（2026-12-04）

机器可读格式见 schemas/delivery-v1.schema.json。schema 校验字段结构，密码学验证还需受信签名地址、原请求绑定和返回数据。执行 npm run feedback:check 后，父目录final-presentation/feedback-acceptance-2026-12-04/ 中生成 trusted-request.json、example-data.json 和 merchant-response.json。

在 codes/ 中执行以下命令可离线验证样例。退出码 0 表示数据、商户签名及付款绑定均通过，退出码 1 表示缺失、无效或输入错误。

    npm run receipt:verify -- ../final-presentation/feedback-acceptance-2026-12-04/trusted-request.json ../final-presentation/feedback-acceptance-2026-12-04/merchant-response.json

scripts/example-receipt-merchant.js 提供独立的协议签发实现，输入受信请求与数据文件，并通过 RECEIPT_EXAMPLE_KEY 指定测试签名私钥。该示例生成测试结算响应，签名证明指定商户对响应的绑定，链上支出核验使用独立 RPC 流程。test/receipt-interoperability.test.js 检查独立实现和离线验证器，以及数据、金额、资源、签名人与缺失回执的反例。
