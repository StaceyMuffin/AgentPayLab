<!-- 中文说明：本文件是合并前 Codes 原型迁移到 Base Sepolia 真实 x402 的英文技术说明，仅作为历史架构参考；当前实现与证据以项目 README、CONTRACT 和 reports/README.md 为准。 -->

# Migrating the MVP to real x402 on Base Sepolia

The MVP now has two modes:

- **Simulation** (`npm run demo`, `npm run experiment`, `npm run agent:sim`) — deterministic, offline, used for the fault matrix.
- **Real x402** (`src/x402-real/`) — official `@x402/*` packages, Base Sepolia, live facilitator.

The real rail has been executed against `https://x402.org/facilitator`: the server issues a 402, the client builds an EIP-3009 payload with a deterministic nonce, and the facilitator verifies it. A successful settlement requires the payer address to hold Base Sepolia USDC; without it the facilitator returns `invalid_exact_evm_insufficient_balance`.

```bash
npm run wallet:gen     # generate payer + merchant wallets, write .env.local
npm run real:check     # balance, chain, facilitator support
npm run real:smoke     # one real paid request + idempotent replay
npm run real:broker    # real payment through the budget broker
npm run real:faults    # official middleware/client + local facilitator; no funds needed
npm run real:faults:onchain  # same faults, real settlements on Base Sepolia
```

Verified transactions and balances are archived in [real-run-codes-prototype.md](real-run-codes-prototype.md).


## Real-mode fault injection

`src/x402-real/server.ts` adds a test-only middleware before `paymentMiddleware`. It wraps `res.write`/`res.end`, and once the middleware has set `PAYMENT-RESPONSE` (settlement succeeded) it can:

- `drop_after_settle` — cache the body, then destroy the response.
- `timeout_after_settle` — cache the body, hold past the client timeout, then destroy.

Faults are off unless `ENABLE_REAL_FAULTS=1` or `startRealServer({ enableFaults: true })`. `src/x402-real/fault-smoke.ts` runs the official middleware/client against an in-process `LocalFacilitator`, so drop/timeout/duplicate/revocation can be tested without test USDC:

```text
normal                 DELIVERED | settlements=1
drop after settle      DELIVERED (replayed) | settlements=2
timeout after settle   DELIVERED (replayed) | settlements=3
duplicate submission   both delivered | settlements=4
after revoke           DENIED [mandate-revoked]
```

The local facilitator does not verify signatures on-chain; it only lets the protocol path run deterministically. The public facilitator path is exercised by `real:smoke` and `real:broker`.

## Market data

The paid endpoint serves a committed snapshot: `fixtures/btc-usd-1h-week.json` (168 closed hourly BTC-USD candles, Binance Spot, `2026-11-07T00:00:00Z` → `2026-11-13T23:00:00Z`). It is refreshed only by `npm run fixtures:refresh`; there are no external market-data calls at runtime. Coinbase and Kraken are available as fallback sources (`--source coinbase`, `--source kraken`).

## External services

| Item | Value |
|---|---|
| Network | Base Sepolia, CAIP-2 `eip155:84532`, chain ID `84532` |
| RPC | `https://sepolia.base.org` |
| Explorer | `https://sepolia.basescan.org` |
| Test USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (6 decimals) |
| USDC faucet | `https://faucet.circle.com` (USDC → Base Sepolia) |
| Testnet facilitator | `https://x402.org/facilitator` |
| x402 docs | `https://docs.x402.org` |
| Seller quickstart | `https://docs.x402.org/getting-started/quickstart-for-sellers` |
| Buyer quickstart | `https://docs.cdp.coinbase.com/x402/buyer/quickstart` |
| Exact EVM scheme | `https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md` |
| x402 repository | `https://github.com/x402-foundation/x402` (formerly `coinbase/x402`) |
| Starter kit | `https://github.com/dabit3/x402-starter-kit` |

## Packages

```bash
npm install @x402/core @x402/evm @x402/express @x402/fetch
npm install viem
```

The current v2 packages are scoped `@x402/*`. Older tutorials use `x402-express` / `x402-fetch` (v1); do not mix versions.

## Adapter 1 — merchant (`src/mock-api.ts`)

Replace the hand-written `x-payment` check with the x402 seller middleware, or keep a thin custom middleware if you need to control settlement timing for fault injection.

- Register the `exact` scheme for `eip155:84532`.
- Price the route at `$0.01` (`10000` in 6-decimal USDC).
- Keep `GET /v1/candles` as the only paid route.
- Point the seller at `https://x402.org/facilitator`.

**Keep the idempotent delivery layer.** x402 middleware settles a payment; it does not know that `request_id` has already been served. Before returning data:

1. If `request_id` is in the delivery cache, return the cached body with a replay marker and **do not settle again**.
2. Otherwise verify/settle, store `request_id -> { txHash, body }`, then return.

Without this, "payment settled but response lost" cannot end with task completion; the agent would have paid but never receive the data.

**Fault injection stays in the merchant**, controlled by `X-Test-Scenario` and enabled only in test mode:

- `drop_after_settle`: settle, store the cache, destroy the socket.
- `timeout_after_settle`: settle, store the cache, hold the response past the client timeout, then drop it.

If the middleware hides the settle step, call the facilitator's `/verify` and `/settle` endpoints directly so the fault can be placed exactly between settlement and response.

## Adapter 2 — payer (`SimulatedChain` in `src/chain.ts`)

Two options:

### Option A — use `@x402/fetch`

Fastest path for a normal call. It wraps `fetch`, handles the 402 challenge, signs, and retries. Good for the baseline client and for a first end-to-end demo.

### Option B — low-level signing (required for deterministic nonces)

The broker needs a **deterministic nonce** so that a retry reuses the same authorization. SDKs often generate a random nonce internally; if the installed version does not expose it, construct the exact-scheme payload yourself:

- Build the EIP-3009 authorization: `from`, `to`, `value`, `validAfter`, `validBefore`, `nonce`.
- Set `nonce = keccak256(taskId || requestId)` (or the SHA-256 equivalent used by the MVP's simulation).
- Sign with viem `signTypedData` using the USDC EIP-712 domain (`name: "USD Coin"`, `version: "2"`, chainId `84532`, verifyingContract `0x036C…CF7e`).
- Encode the payload into the request header expected by the installed x402 version.
- **Persist the signed payload** in the ledger (`payments.proof`) so retries reuse identical bytes.

The nonce must be valid for long enough to cover retries (the MVP uses one hour).

## Header versions

Check the version you install:

- Current v2 docs use `PAYMENT-REQUIRED` (402 response) and `PAYMENT-SIGNATURE` (retry request).
- Older v1 examples use `X-PAYMENT` / `X-PAYMENT-RESPONSE`.

Pick one version, pin it in `package.json`, and do not mix headers from blog posts.

## Adapter 3 — reconciliation

Replace the in-memory nonce registry with an on-chain read:

```solidity
function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
```

Using viem:

```ts
const settled = await publicClient.readContract({
  address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  abi: usdcAbi,
  functionName: "authorizationState",
  args: [payer, nonce],
});
```

This answers "did the money actually move?" even when the HTTP response was lost. Keep the same rule as the MVP: **never release a reservation while the settlement state is unknown**.

For the tx hash, use the `PAYMENT-RESPONSE` / `X-PAYMENT-RESPONSE` header when available, or look up the `AuthorizationUsed` / `Transfer` event for the nonce.

## Adapter 4 — mandate and revocation

The MVP uses a local mandate record plus `revoked_at`. For the real prototype:

- Sign the mandate with EIP-712 over `{ mandateId, agent, perTxCap, taskCap, dailyCap, validAfter, validUntil, payToAllowlist }`.
- Verify the signature in the broker before every payment.
- Optional on-chain `MandateRegistry`:
  - `createMandate(bytes32 mandateId, address agent, uint256 perTxCap, uint256 taskCap, uint256 dailyCap, uint64 validUntil)`
  - `revoke(bytes32 mandateId)`
  - `isActive(bytes32 mandateId) view returns (bool)`
- The broker reads `isActive` (or caches it with a short TTL) immediately before signing.
- Effective revocation time = block timestamp. Payments settled before it are `pre_revocation`; payments signed after are forbidden.
- Pending requests that have not signed are cancelled; already-signed requests may still settle, and the report must separate them.

## Environment variables (never commit)

```bash
NETWORK=eip155:84532
RPC_URL=https://sepolia.base.org
FACILITATOR_URL=https://x402.org/facilitator
USDC_ADDRESS=0x036CbD53842c5426634e7929541eC2318f3dCF7e
PAY_TO_ADDRESS=0x...
PAYER_PRIVATE_KEY=0x...        # test wallet only
```

Add `.env` to `.gitignore`. Use fresh test wallets; no real funds.

## Acceptance tests for real mode

Run the same matrix as simulation mode and require:

1. Normal: 24/24 completed, 24 settlements, ledger spend = on-chain spend.
2. Lost response: 24/24 completed, 24 settlements, 0 duplicates, replay count > 0.
3. Duplicate submission: 24 settlements, 0 duplicates.
4. Concurrency: budget for 12 calls → 12 settlements, 12 denied, 0 overspend.
5. Revocation: 0 payments after the effective revocation timestamp.
6. Baseline: same faults produce duplicate charges or overspend.

If the real run diverges, the likely causes are nonce control in the SDK, header version mismatch, or the merchant settling before its idempotency cache is written.
