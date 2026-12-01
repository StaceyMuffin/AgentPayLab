# x402 数据交付收据 v1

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
