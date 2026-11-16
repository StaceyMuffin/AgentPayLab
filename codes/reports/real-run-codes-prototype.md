<!-- 中文说明：本文件归档合并前 Codes 原型在 Base Sepolia 上的真实 x402 测试网运行。它是历史钱包与交易证据，不代表当前合并版代码已经通过同一验收。 -->

# Verified real x402 runs — Base Sepolia

Date: **2026-11-14**
Network: Base Sepolia (`eip155:84532`, chain ID `84532`)
USDC: `0x036CbD53842c5426634e7929541eC2318f3dCF7e`
Facilitator: `https://x402.org/facilitator`

| Role | Address |
|---|---|
| Payer | `0x15d312e112a882dF8c5DD6409A85476c6A2726b8` |
| Merchant (`payTo`) | `0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC` |

Payer was funded with 20 testnet USDC from `https://faucet.circle.com` (USDC → Base Sepolia). `.env.local` holds the keys and is gitignored.

An earlier partial fault run spent 0.02 USDC before hitting the public RPC's 200-block `eth_getLogs` limit; that limit is now handled in chunks, and only the successful run is listed below. Final balance: 19.92 USDC.

## 1. Single paid request + idempotent replay

```bash
npm run real:smoke
```

- HTTP 200, one settlement
- tx: [`0x30dba9397f313ae8d286fdd05d9dc4c161673e065874d20da95221b2036aa994`](https://sepolia.basescan.org/tx/0x30dba9397f313ae8d286fdd05d9dc4c161673e065874d20da95221b2036aa994)
- block: `58601875`, status `0x1`
- payer: 20 → 19.99 USDC
- merchant: 0 → 0.01 USDC
- `authorizationState(nonce)`: `true`
- second request with the same `request_id`: HTTP 200, `replayed: true`, **no new tx**

## 2. Paid request through the budget broker

```bash
npm run real:broker
```

- result: `DELIVERED`
- tx: [`0x26ef58f2f3e0f525ac2a7ca6546035c5344f97e24e82baa17d316be56955dc6e`](https://sepolia.basescan.org/tx/0x26ef58f2f3e0f525ac2a7ca6546035c5344f97e24e82baa17d316be56955dc6e)
- block: `58601928`, status `0x1`
- ledger: budget `0.02 USDC`, spent `0.01 USDC`, payments `1`
- deterministic nonce equals the on-chain EIP-3009 nonce

## 3. Real on-chain fault injection

```bash
npm run real:faults:onchain
```

Scenarios: normal, `drop_after_settle`, `timeout_after_settle`, duplicate submission, revocation.

```text
normal                 DELIVERED
drop after settle      DELIVERED (replayed)
timeout after settle   DELIVERED (replayed)

duplicate submission
  both delivered: true

after revoke           DENIED [mandate-revoked]

summary
  budget:               0.060000 USDC
  settled:              4 (0.040000 USDC)
  duplicate charges:    0
  post-revoke payments: 0
  payer balance:        19.96 → 19.92 USDC
```

Settlement transactions (all status `0x1`):

| Scenario | Tx | Block |
|---|---|---|
| normal | `0xa89375e2448478c2eae12d7b9485a476e3fc4c2ab3dc25ad3779f38d941075e1` | 58602207 |
| drop after settle | `0x77bd5d708ff1a40da0fc30f6e31cfbb427b2c298bc00239f1460d5a9292ac3fd` | 58602212 |
| timeout after settle | `0xc2b8481d6daf3a67ea21f233473dafcb8403655d60773d5437866a24775b3e5f` | 58602223 |
| duplicate submission | `0xe741d2030e64dd1ff565933102cf11f117292b14ce1cea89e113125cfe7d0e68` | 58602245 |

What the run proves:

- The merchant uses the official `@x402/express` middleware and the public facilitator.
- The client builds a real EIP-3009 `TransferWithAuthorization` with `keccak256(requestId)` as the nonce.
- When the response is dropped or times out **after settlement**, the broker reconciles via `USDC.authorizationState`, marks the payment settled, and retries with the same `request_id`; the merchant's idempotent cache returns the data without a second payment.
- Two concurrent submissions for the same logical request settle once.
- After revocation, the broker refuses to sign a new payment.
- Duplicate charges: 0; post-revocation payments: 0.

## 4. Real agent run

```bash
npm run real:agent
```

The policy agent plans three candle purchases, executes them through the broker on Base Sepolia, and produces the report.

```text
[planner] buy hour 144 (0/3 done, 0.03 USDC left)
[agent]   BTC-USD:144 -> DELIVERED
[planner] buy hour 145 (1/3 done, 0.02 USDC left)
[agent]   BTC-USD:145 -> DELIVERED
[planner] buy hour 146 (2/3 done, 0.01 USDC left)
[agent]   BTC-USD:146 -> DELIVERED
[planner] all 3 hours delivered

completed: 3/3
settled:   3 (0.030000 USDC)
duplicates:0
balance:   19.92 → 19.89 USDC
```

Transactions (all status `0x1`):

| Hour | Tx | Block |
|---|---|---|
| 144 | `0x833f29c2365636c6546b915fa0d1bf66bca4cfc7a0baf54d14c988886d7317f7` | 58617865 |
| 145 | `0x14e55a1112bcd8617a3e3a0d3ac217843845c4718b5de7abbe707713a2ce817a` | 58617871 |
| 146 | `0x2a8e60be5733b95ed08ba3c137cf15826cd8b6fcbb80672cf45dffd912b006fe` | 58617875 |

## Reproduction

```bash
cd Codes/mvp
npm run real:check
npm run real:smoke
npm run real:broker
npm run real:faults:onchain
```

The local-facilitator fault test (`npm run real:faults`) covers the same scenarios without spending test USDC.
