# AgentPay Lab

[English](README.md) | [Chinese](README.zh-CN.md)

AgentPay Lab is an MSBD5017 course project for controlled purchases of paid API services by AI agents. It combines task budgets, signed spending mandates, hierarchical delegation, payment recovery and delivery auditing. The implementation uses Node.js, Express, SQLite and the x402 v2 SDK.

The application provides an experiment workspace, a three-strategy comparison view and a Qwen conversation interface. Local simulation runs without a wallet or model API key. Optional integrations connect Qwen tool calls and Base Sepolia test-USDC payments to the application.

## 1. Quick start

Requirements: **Node.js 22.13.0 or later** and npm. Dependency installation requires network access; the default simulation runs locally afterward.

From the repository root:

```sh
node --version   # must be 22.13.0 or later
cd codes
npm ci --ignore-scripts
cp .env.example .env
npm test
npm start
```

Copy `.env.example` only on first setup; keep an existing `.env`. The template uses `PORT=4317` and `X402_ENABLED=false`, with optional credentials left blank.

Open **http://127.0.0.1:4317/#workspace**. If `PORT` has been changed, use that port. The terminal prints the active address. Stop the service with **Ctrl+C**; persisted history remains under `data/`.

| View | Path | Purpose |
| --- | --- | --- |
| Workspace | `/#workspace` | Run tasks, inspect budgets and authorizations, recover payments and export results. |
| Comparison | `/#compare` | Compare three application strategies using local simulation. |
| Agent | `/#agent` | Use Qwen conversations after configuring a model endpoint. |
| Connections | `/#connections` | Inspect configuration and run read-only testnet preflight checks. |

README language selection does not change the application's interface language.

## 2. Features and architecture

- **Budget admission:** check spending plus outstanding reservations before admitting a request; reserve its price within a SQLite `BEGIN IMMEDIATE` transaction.
- **Signed authorization:** EIP-712 mandates bind the principal, agent, permitted resources, payment destination, network, asset, limits and validity period. Version 2 supports signed parent/child delegation and cumulative limits across descendant tasks.
- **Idempotency and recovery:** persist payment identities and authorizations; retries recover the original purchase. An uncertain outcome retains its reservation until reconciliation establishes settlement or expiry without payment.
- **Revocation:** reject new admissions under a revoked task or mandate chain. Requests admitted before the cutoff can still settle or recover their deliveries.
- **Delivery verification:** check returned data, the x402 merchant receipt and the custom `agentpay.delivery.v1` signature binding data to payment. A delivery dispute preserves confirmed spending.
- **Audit and fees:** inspect requests, payments, reservations and events; export task JSON and metrics CSV. Service fees, model usage and available network-fee evidence are recorded separately.

The workspace planner requests resources; server-side code controls authorization and spending. The mandate registry and budget ledger reside in local SQLite. Testnet purchases use the buyer adapter, a separate merchant service, a facilitator and independent RPC checks. The Qwen conversation interface has its own session budget; workspace mandate delegation is a separate mechanism.

## 3. Workloads and comparison scenarios

Prices and budgets use integer micro-USDC: **1 USDC = 1,000,000 micro-USDC**.

| Workload | Data | Price per unit | Default task budget |
| --- | --- | ---: | ---: |
| `assets` | Fixed synthetic BTC, ETH and SOL snapshots | 0.001 USDC | 0.005 USDC |
| `hours` | Last 24 candles from a frozen Binance BTCUSDT hourly fixture | 0.01 USDC | 0.24 USDC |

Both workloads read local data, including in testnet mode. Provenance and fixture checksums are documented in [DATA.md](DATA.md).

| Strategy ID | Application behavior |
| --- | --- |
| `baseline` | A separate payment for each attempt, with a per-call limit. |
| `idempotent` | Reuse the logical purchase's payment identity, without cumulative task-budget or revocation enforcement. |
| `controlled` | Add atomic reservations, cumulative limits, revocation checks and reconciliation. |

All three strategies use the same delivery checks. These are application-level comparisons. Testnet tasks use `controlled`; the weak comparison strategies run in simulation.

| Scenario ID | Injected condition |
| --- | --- |
| `normal` | Normal purchase |
| `lost_response` | Response lost after payment |
| `timeout_after_payment` | Timeout at the post-payment response boundary |
| `duplicate` | Repeated submission |
| `concurrent` | Requests compete for a shared budget |
| `revoke_pending` | Revocation while a payment is in flight |
| `stress_network_drop` | Connection lost after merchant accounting |
| `stress_partial_response` | Incomplete returned data |
| `stress_invalid_receipt` | Invalid merchant receipt |
| `stress_duplicate_retry` | Four concurrent submissions of one logical request |

The last four scenarios are simulation-only. Benchmark scripts give `concurrent` a budget of 0.002 USDC for asset snapshots or 0.12 USDC for hourly candles. Other scenarios use the workload's default budget.

## 4. Tests and experiment reproduction

Run these commands in `codes/`. They use local fixtures and simulation or injected chain-state responses, without testnet transactions or model calls.

### Automated tests

```sh
npm test
```

The current revision was verified with **152 tests passing**, covering budget admission, delegation, revocation, recovery, receipts, HTTP behavior, agent tools and fee accounting. `npm run test:log` runs the same suite and replaces `reports/test.log`.

### Reproduce the report's local evaluation

```sh
npm run feedback:check -- ../report-validation
npm run receipt:verify -- ../report-validation/trusted-request.json ../report-validation/merchant-response.json
```

`feedback:check` generates:

- Ten scenarios × three strategies × three repetitions: **90 task runs**, stored as 30 comparison records.
- Five delegation runs: a 0.005 USDC parent cap, worker allocations of 0.003 and 0.002 USDC, and three tasks demanding 0.006 USDC in total.
- Three injected recovery outcomes: expired and unpaid, settled, and unknown.
- A signed example response and the trusted request for offline receipt verification.

The directory contains `results.json`, signed mandate fixtures, `trusted-request.json`, `merchant-response.json` and `example-data.json`. Supplying an output directory avoids the script's historical default location. Reusing a directory replaces its generated files.

### Additional benchmarks

```sh
npm run benchmark -- --out local-assets
npm run benchmark -- --stress --out local-stress
npm run benchmark -- --repeat 20 --fault-rate 0.3 --seed 7 --out local-repeated
npm run benchmark:hours -- --repeat 10 --fault-rate 0.2 --out local-hours
```

The standard benchmark runs six scenarios. `--stress` selects only the four additional scenarios. Each command writes `reports/<prefix>.json`, `<prefix>.csv` and `<prefix>-summary.csv`. Repeated JSON output contains every repetition; the main CSV contains the first repetition and the summary aggregates all repetitions. Prefixes must use lowercase letters, digits and hyphens.

### Audit demo

```sh
npm run demo:audit
```

Open **http://127.0.0.1:4388/#workspace**, unless `PORT` overrides it. This in-memory demo creates a signed delegation tree and an incomplete-data dispute: one worker makes three payments, two deliveries are accepted, and total parent spending is 0.005 simulated USDC. State is cleared on exit.

## 5. Optional Qwen integration

Set these values in the local `.env`, then restart `npm start`:

```dotenv
DASHSCOPE_API_KEY=<YOUR_API_KEY>
DASHSCOPE_MODEL=qwen-plus
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
```

Use an API key and endpoint from the same service region. Open `/#agent`. A useful first prompt is: "Check the wallet balances and my session budget. Do not make a payment."

Tools support wallet and budget queries, service discovery, invoices, payments, original-payment recovery, RPC verification, reconciliation and ordinary USDC transfers. The default session budget is 0.1 test USDC and can be changed by the user. The model cannot raise it. Private keys and signed payment headers remain on the server.

Workspace Qwen tasks support the normal three-asset workload. Use the scripted planner for fault comparisons and hourly candles. Model API charges are separate from the service budget. Optional `MODEL_FEE_RATES_JSON` estimates costs using user-supplied rates; usage without a rate remains unpriced.

`npm run agent:check` is a separate integration script targeting **port 4330**. Run the application on that port before using it. It invokes Qwen and creates an unpaid invoice; `-- --pay` additionally requests one 0.001 test-USDC payment. It reuses and updates the checkpoint under `reports/qwen-wallet-integration-2026-12-01/`. To preserve that archive, use the web interface for a new demonstration.

## 6. Optional Base Sepolia payments

Testnet mode uses **Base Sepolia (`eip155:84532`)** and test-USDC contract `0x036CbD53842c5426634e7929541eC2318f3dCF7e`.

### Configure the buyer and merchant

```dotenv
X402_ENABLED=true
X402_PRIVATE_KEY=<YOUR_TEST_PAYER_PRIVATE_KEY>
X402_PAY_TO=<YOUR_TEST_MERCHANT_ADDRESS>
X402_RECEIVER_PRIVATE_KEY=<YOUR_TEST_MERCHANT_PRIVATE_KEY>
X402_MERCHANT_URL=http://127.0.0.1:4022
X402_FACILITATOR_URL=https://x402.org/facilitator
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
```

Use separate payer and merchant accounts. The included merchant signs receipts with `X402_RECEIVER_PRIVATE_KEY`, or with a separate `X402_RECEIPT_PRIVATE_KEY`. For a separate signer, configure the matching public `X402_RECEIPT_SIGNER` address on both sides. Keep keys in local configuration; `.env` and `data/` are excluded from Git.

Fund the payer with Base Sepolia test USDC. Ordinary `transfer_usdc` calls also require test ETH for gas. `npm run live:setup -- --create-wallets` can create missing local wallet configuration; it does not fund wallets or submit payments.

With the default local merchant URL, `npm start` can start the included merchant automatically. `npm run merchant` starts it separately. If changing its port, set both `X402_MERCHANT_URL` and `X402_MERCHANT_PORT` consistently. In another terminal, run:

```sh
npm run live:preflight
npm run live:acceptance -- --scenario normal
```

Preflight checks the facilitator, RPC, balances and merchant quote without payment. Acceptance without `--pay` displays the planned run without executing it.

### Sign a workspace mandate and execute a purchase

Copy `examples/mandate.example.json` to `mandate-input.json`. Replace its `payTo` placeholder and review its resources, agent and limits. The example targets the scripted three-asset task. Supply the principal's signing key through `MANDATE_PRIVATE_KEY` in the local shell environment.

```sh
npm run mandate:sign -- mandate-input.json --out signed-mandate.json
npm run live:acceptance -- --mandate signed-mandate.json --scenario normal --out live-local-normal --pay
```

The second command submits testnet payments: the normal asset run buys three units totaling 0.003 test USDC and writes `reports/live-local-normal.json`. A signed mandate can also be imported through the workspace's payment-authorization settings. Without a mandate file, the acceptance script can generate a local test mandate using `MANDATE_PRIVATE_KEY`, falling back to the payer key.

For signed revocation:

```sh
npm run mandate:revoke -- signed-mandate.json --out revocation.json
```

Import it through the same authorization settings. Revocation stops new admissions; it does not reverse settled transfers. Hierarchical mandates are documented in [MANDATE.md](MANDATE.md). The Qwen chat's session budget is configured independently.

## 7. Results and evidence

Fresh local runs and archived testnet observations are separate evidence sources:

| Evidence | Location | Recorded scope |
| --- | --- | --- |
| Local evaluation | Directory supplied to `feedback:check` | 90 tasks, five delegation runs, three injected recovery outcomes and a signed receipt example. |
| Qwen invoice acceptance | [acceptance.json](reports/qwen-wallet-integration-2026-12-01/acceptance.json) | One 0.001 test-USDC invoice paid; settlement and test-invoice delivery checks passed. |
| Signed-mandate normal purchase | [live-acceptance.json](reports/live-acceptance.json) | Three delivered units, three payments totaling 0.003 test USDC and independent RPC verification. |
| Fault batch and reconciliation | [Initial batch](reports/live-acceptance-faults.json), [reconciliation](reports/live-acceptance-faults-reconciliation.json) | Revocation passed; two delayed settlements were recovered. Four scenarios remained incomplete, with nine authorizations pending at the recorded reconciliation checkpoint. |

A passing run meets its scenario outcome and relevant accounting and authorization checks. Correct budget rejection and a recorded invalid-delivery dispute can be successful outcomes. The 90 tasks include all three strategies; the full controller accounts for 30 runs. The report's stress table excludes the normal control, leaving 27 runs per strategy.

The archived testnet observations do not establish completion of the 24-candle workload or every fault scenario. Local durations measure application execution rather than general blockchain performance.

## 8. Code and documentation map

| Location | Responsibility |
| --- | --- |
| `server/engine.js`, `server/mandate.js` | Tasks, reservations, delegation, revocation and audit. |
| `server/adapters.js`, `server/deterministic-scheme.js` | Model integration, x402 buyer and persistent authorization. |
| `server/live-merchant.js`, `server/chain.js` | Merchant/cache and independent chain verification. |
| `server/delivery-receipt.js`, `schemas/` | Signed delivery evidence and receipt structure. |
| `server/agent-runtime.js`, `server/payment-service.js` | Qwen conversations, session budgets, invoices and payments. |
| `public/`, `scripts/`, `test/` | Browser interface, experiment commands and automated tests. |
| `data/` | Local SQLite state, authorization material and chain evidence. |
| `fixtures/`, `reports/` | Frozen data and archived experiment records. |

Detailed references: [mandates](MANDATE.md), [delivery receipts](DELIVERY_RECEIPT.md), [state transitions](STATE.md), [data provenance](DATA.md), [agent tools](AGENT_TOOLS.md), [API and invariants](CONTRACT.md), [report archive](reports/README.md), [test coverage](TESTING.md), [repo structure index](PROJECT_INVENTORY.md), and [JSON field convention](JSON_METADATA.md). Older logs and dated reports describe their own snapshots; the commands above describe the current implementation.

### Local notes

`local-notes/` is not published with the repo (it's in `.gitignore`); it stays on each contributor's machine as internal process notes:

| File | Content |
| --- | --- |
| `DEVLOG.md` | Chronological dev log: what code changed, what commands ran, what broke. |
| `MERGE.md` | Provenance notes from multi-branch merges: what's original vs. ported, and where the merge changed behavior. |
| `DIRECTION.md` | Product-direction and design-rationale discussion, not an API reference. |
| `DESIGN.md` | Draft front-end visual spec: color and spacing tokens. |
| `TEACHER_FEEDBACK_IMPLEMENTATION.md` | Item-by-item tracking of instructor feedback: whether it's addressed, which code handles it, and how strong the evidence is. |

These are a trace of the writing process, not something needed to run or understand the code. For reviewing the actual implementation, use the published docs (table above) and the source.

## 9. Scope and troubleshooting

This is a local course prototype listening on `127.0.0.1`. It trusts the controller, local database and configured merchant signer. Workspace mandate enforcement is off-chain. It has no multi-user isolation, production deployment, live market feed or swap flow. Simulation shares local merchant/controller state; the testnet merchant runs separately.

- **Port occupied:** change `PORT` in `.env`, restart and use the printed URL.
- **No Qwen response:** check the API key, model and regional endpoint; restart after changes.
- **Testnet not ready:** start the merchant and run `npm run live:preflight` before payment.
- **Hourly fixture unavailable:** check `fixtures/btc-usd-1h-week.json` and remove `DATA_MODE=synthetic` if hourly data is needed.
- **Uncertain payment:** inspect the existing request and use recovery/reconciliation, retaining its original identity and authorization.
- **SQLite experimental warning:** Node.js may print it for its built-in SQLite module. Check the exit status and test summary for the actual result.
