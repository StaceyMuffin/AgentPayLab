# Interim Presentation Report

**MSBD5017 · 21 November 2026 · 3 minutes · 3–4 slides + front page**

**Revision 4 — 16 November 2026.** This revision corrects the x402 description: x402 V2 (December 2025) adds reusable sessions and wallet-based identity (with full Sign-In-With-X as a fast-follow), and Batch Settlement (May 2026) adds a pre-funded channel with cumulative vouchers and batched settlement. These are real payment-layer advances, but they do not provide task-level delivery or fulfillment guarantees. `codes/` passes **93 automated tests** and is now the only code tree in the workspace; the original trees were removed after the evidence needed by this report was archived into `codes/reports/`. The testnet wallet is the project Codes wallet (payer `0x15d312e1…26b8`, merchant `0x2fe546Aa…c9dC`). The merged build completed two live BTC tasks on Base Sepolia — one scripted and one Qwen — at 0.001 test USDC each. The P0 layer adds seeded repeated experiments, a six-scenario live acceptance harness and reconciliation of unknown settlements.

This document is the content for the presentation, not the slide design itself. It follows the required framework: front page, problem, solution, progress, and specific feedback questions. The appendix holds the evidence and numbers you may be asked about but should not read out.

---

## Front Page

**Project title**

> Capped and Revocable: Budget-Controlled Payments for AI Agents

**Team**

- YANG, Mengfei
- LOU, Tianhao
- XIAO, Yushan

**Presenter(s):** [TBD]

**One-sentence description**

> We let an AI agent buy data and run an analysis under a user-approved budget, with a receipt for every payment and a switch the user can turn off at any time.

**Intended users / target industry**

AI trading teams, agent-platform operators, and any business whose agents pay per API call — starting with paid market data.

---

## In plain terms (reference, not a slide)

An AI agent can buy data from a paid API. The danger is simple: the API charges, then the reply is lost; the agent tries again and the user pays twice. Or several purchases run at once and quietly exceed the budget. Or the user switches the agent off, but a payment already on its way still lands.

Our code puts a **budget broker** between the agent and the paid API:

- **Before** each purchase, it sets money aside from a user-approved budget. If the budget is exhausted, the purchase is refused before any payment is made.
- Every purchase has a stable identity and a deterministic payment code. A retry reuses the same code, so one purchase can be charged at most once.
- If a reply is lost, the broker checks the payment record and the chain to see whether the money already moved; it does not pay again.
- **Revocation** stops new purchases. Payments already in flight are reported separately, not hidden.
- Every request, payment and delivered data item is recorded, so the user can audit what happened.
- A **baseline** without these controls shows the failures: duplicate charges, overspending and payments after revocation.

On the Base Sepolia test network, the code has made real test payments (test money, no real value) and verified them independently. The experiment numbers come from repeatable simulations, not live trading. Blockchain is only the payment rail here; the controls that prevent duplicate charges and overspend live in the broker’s task state machine.

---

## Slide 1 — Problem and Pain Point

**Headline**

> Agents can pay. They can’t be trusted with a budget.

**The concrete failure**

An agent needs 24 hourly BTC candles at $0.01 each to produce a volatility report. The API times out **after** the payment settled. The agent retries and pays twice. The task budget silently breaks. The user revokes the agent — but the in-flight request still gets charged.

**Why this matters**

x402 has made machine payments cheap and fast: Coinbase reports more than 165 million x402 transactions by May 2026. It is also no longer just one request and one settlement. **x402 V2** (December 2025) adds reusable, wallet-authenticated sessions, and **Batch Settlement** (May 2026) adds a pre-funded channel, cumulative vouchers and batched on-chain settlement. But these are **payment-layer** improvements: they change how money is authorized and settled, not whether a multi-call task was delivered. Money and state still leak when execution is interrupted.

**Why current solutions are inadequate**

- **x402** is a payment-request protocol. V2 sessions and Batch Settlement make repeated calls cheaper, but the protocol does not define task budgets, delivery confirmation, retry/revocation rules, or recovery when a response is lost.
- **AP2 / ACP** focus on payment authorization and checkout; by themselves they do not track whether an arbitrary multi-step task completed.
- **Wallet session keys** cap total spend, but they do not know whether the task succeeded. A retry after a lost response can still double-charge.
- **Trading bots** require manual monitoring and top-ups. There is no audit trail, and revocation is slow.

**The gap**

Payment rails are improving; the **task layer** is still missing. Nobody ties together **request state, payment state, and task outcome** across a multi-call task.

*Payment layer: who may pay, how much, to whom, and when it settles. Task layer: what was requested, what was delivered, what to retry, what to revoke, and how to recover.*

*Visual suggestion: one horizontal timeline — Request → Paid → Response lost → Retry → Double charge → Revoke fails.*

---

## Slide 2 — Proposed Solution and Innovation

**Headline**

> A budget broker between the agent and the API.

**What it does**

1. The user grants a **capped, revocable mandate**: per-call cap, task budget and daily cap.
2. The agent plans which data to buy.
3. The **broker** reserves budget before signing, pays through x402, and adds the task layer: it records the request, payment and result, and reconciles a lost response against the chain.
4. The merchant returns data; the agent produces the analysis report.

**Three mechanisms**

- **Three-tier mandate plus task-level reservation.** Per-call cap, task budget and daily cap are checked in one atomic SQLite transaction, so concurrent calls cannot overspend the task budget or the day.
- **Deterministic EIP-3009 nonce.** The nonce is derived from `keccak256(taskId, paymentId)`. A retry reuses the same authorization, so it can settle at most once; a lost response is resolved by reading `USDC.authorizationState(nonce)`, not by paying again.
- **Defined revocation semantics — admission cutoff.** After revocation, no new request is admitted. Payments already admitted before the cutoff may still settle, and are reported separately as late settlements. This boundary is stated explicitly because the alternative “cancel before signing” rule gives different counts.

**Innovation**

> Payment protocols now cap *how much* an agent can spend per call, per session or per batch. We make the cap follow the *task*, and we tie every payment to a request and a result, including retries and revocation.

**Value**

- No duplicate charges and no overspend.
- Auditable fee records and safe delegation.
- Reusable for any agent that pays per API call — data, compute, storage — not only trading.

*Visual suggestion: four-box flow — Principal → Broker → Paid API → Report; add a revocation arrow back to the broker.*

---

## Slide 3 — Progress Update and Feedback Questions

**Headline**

> Working end-to-end, now in one merged codebase.

**Completed**

- **One merged codebase** (`codes/`): the teammate’s AgentPay Lab Web console as the base, with the prototype’s deterministic nonce, on-chain authorization reconciliation, three-tier mandate limits, frozen Binance workload and human-intervention classification folded in. **93 automated tests pass** (`cd codes && npm test`); the original trees were removed after the needed evidence was archived.
- **Deterministic fault matrix** (simulation): 6 scenarios × 3 arms × 2 workloads = **36 runs**, covering normal, lost response, timeout after settlement, duplicate submission, concurrency and revocation.
- **Full controller (`controlled`)**: 0 duplicate charges, 0 overspend, 0 post-revocation admissions in every scenario.
- **Baseline on the 24-candle workload** reproduces the failure we are preventing: **5** duplicate charges under lost responses ($0.05), **5** after-settlement timeouts ($0.05), **24** under duplicate submission ($0.24), **$0.12** overspend under concurrency, and **19** admissions/settlements after revocation.
- **Three-arm ablation**: the idempotent-only arm reproduces the controller’s zero duplicates, but still overspends $0.12 under concurrency and still admits 19 payments after revocation. Each control is attributed to a measured failure, not asserted.
- **Two workloads**: 3 synthetic assets at $0.001 (UI default) and the last 24 of 168 closed BTC hourly candles at $0.01 each, checksum-pinned to a Binance snapshot (raw SHA-256 `252dd98d…`, normalised `b1d24031155d…`). No live market-data call at runtime.
- **Repeatable experiments**: `npm run benchmark -- --repeat N --fault-rate R --seed S` repeats each scenario and writes means, sample standard deviations and 95% intervals. A 5-run, `faultRate=0.5` sample on the 3-asset workload gives the baseline a mean of 1.4 duplicate charges (standard deviation 1.14) under lost responses, while the controller stays at 0.
- **Reconciliation**: the controller probes the on-chain authorization state for unknown requests and records `onchain_settlement_discovered` without releasing the reservation; the merchant can reconcile `pending` rows from the stored payer/nonce via `POST /reconcile`; a bounded `scan:transfers` tool lists USDC Transfers for a payer/payTo window.
- **Real x402 on Base Sepolia**: 8 recorded settlements — 6 on the Codes wallet from the pre-merge prototype (0.01 each) and 2 on the merged build with the same wallet (0.001 each, scripted and Qwen) — covering normal purchase, lost response, timeout after settlement and duplicate submission. A six-scenario live-acceptance harness is implemented; only the normal path has been executed so far, so fault scenarios remain simulation evidence.
- **Optional Qwen agent**: a real Bailian `qwen-plus` model calls `get_market_data` in up to six tool rounds; assets are whitelisted and the broker enforces budget, nonce and revocation. Experiments use the scripted planner by default; the LLM path is limited to the 3-asset normal scenario.

**In progress**

- Run the implemented live-acceptance harness for the six fault scenarios and the 24-candle workload.
- EIP-712 signed mandate with expiry and cryptographic principal attribution; on-chain mandate registry.
- Separate ledger entries for service fee, trading principal and network fee.
- Collect a larger seeded repeated run for final statistics; the current 5-run sample is preliminary.

**Next**

- Final experiment set, comparison with AP2 / MPP / ACP, demo video and final report.

**Risks**

- A merchant row without payer/nonce still cannot be reconciled and fails closed; rows with a deterministic authorization can now be reconciled from the chain.
- The on-chain authorization probe is read-only: `used=false` does not prove the payment was never submitted, so the reservation is preserved.
- The 24-candle workload is script-only; the LLM path supports only the 3-asset normal scenario.
- The integration targets x402 `exact`; V2 sessions and Batch Settlement are not implemented.
- The default experiment is still one deterministic run per cell; repeated runs need `--fault-rate` to produce variance.

**Specific questions for feedback**

1. **What evidence would convince you that a paid API call was actually delivered — the on-chain settlement, a signed merchant receipt, or the task output itself?**
2. **Should budget control live in a separate payment broker, or inside the agent framework / wallet?**

---

## 3-Minute Script

**0:00–0:20 — Opening**

> Hi, I’m [name] from team [team]. We build a budget layer for AI agents that pay per API call. In one sentence: we let an agent buy data and produce an analysis under a user-approved budget, with a receipt for every payment and a switch the user can turn off.

**0:20–1:05 — Slide 1**

> Here is the problem. An agent needs 24 hourly BTC candles at one cent each to produce a volatility report. The API times out after the payment settled. The agent retries and pays twice. The budget silently breaks, and revoking the agent does not stop the in-flight charge. This matters because x402 has moved beyond one-shot payments: V2 adds reusable sessions, and batch settlement lets many calls settle at once. But those are still payment-layer tools; they do not know whether a multi-call task was delivered. Wallet spend caps do not know either; trading bots need manual monitoring. The gap is the task layer: connecting request state, payment state, and task outcome.

**1:05–2:05 — Slide 2**

> Our solution is a budget broker between the agent and the API. The user grants a capped, revocable mandate with a per-call cap, a task budget and a daily cap. The agent plans the calls. The broker reserves budget before signing, pays through x402, records the request, payment and result, and reconciles a lost response against the chain. Three mechanisms make it work: atomic task-level reservation, so 24 concurrent calls cannot overspend; a deterministic nonce derived from the task and payment, so a retry reuses the same authorization and can settle at most once; and a clear revocation rule — revocation is an admission cutoff, so no new request is admitted, while payments already in flight are reported as late settlements. The innovation is that the cap follows the task, and every payment is tied to a request and a result. That means no duplicate charges, no overspend, and auditable fee records — for any agent that pays per call, not only trading.

**2:05–2:50 — Slide 3**

> We have it working end to end in one merged codebase with ninety-three automated tests. The fault matrix compares three arms across two workloads, thirty-six simulated runs. On the 24-candle workload, the baseline creates five duplicate charges under lost responses, five after timeouts, twenty-four under duplicate submission, a twelve-cent overspend under concurrency, and nineteen payments after revocation. The full controller has zero of each, and the idempotent-only arm shows which control removes which failure. We also built a seeded repeat runner and a live acceptance harness for all six scenarios; the fault matrix on chain is the next step. On Base Sepolia we have eight recorded settlements: six on the Codes wallet from the pre-merge prototype, covering normal, lost response, timeout and duplicate submission, and two on the merged build — one scripted and one Qwen — both on the normal path. Next we run that harness on chain, then add a signed mandate, separate fee categories and the demo. Two questions for you: what evidence would convince you a paid call was actually delivered — the on-chain settlement, a signed merchant receipt, or the task output? And should budget control live in a separate broker, or inside the agent framework or wallet?

**2:50–3:00 — Closing**

> Thank you. We want the project to be judged on reliability, not just a successful demo.

---

## Appendix A — Experiment Results

All rows below come from the deterministic in-process simulation in `codes/` (`npm run benchmark` for the 3-asset workload, `npm run benchmark:hours` for the 24-candle workload), not from the chain. Each cell is **one deterministic run** per strategy and scenario. Three arms are compared: **controlled** (idempotency + budget + revocation), **idempotent** (idempotency only) and **baseline** (no controls). Real-chain runs are in Appendix B. Appendix A.3 adds a seeded repeated sample from the `--repeat`/`--fault-rate` layer.

### A.1 24-candle workload (24 BTC hourly candles, $0.01 each, task budget $0.24)

| Scenario | Arm | Completed | Settled | Spent | Duplicate charges | Overspend | Post-revoke admissions | Late settlements | Human interventions |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| normal | controlled | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| normal | idempotent | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| normal | baseline | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| lost response (hours 144, 149, 154, 159, 164) | controlled | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| lost response (hours 144, 149, 154, 159, 164) | idempotent | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| lost response (hours 144, 149, 154, 159, 164) | baseline | 24/24 | 29 | $0.29 | 5 ($0.05) | $0.05 | 0 | 0 | 5 |
| timeout after settlement | controlled | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| timeout after settlement | idempotent | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| timeout after settlement | baseline | 24/24 | 29 | $0.29 | 5 ($0.05) | $0.05 | 0 | 0 | 5 |
| duplicate submission | controlled | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| duplicate submission | idempotent | 24/24 | 24 | $0.24 | 0 | $0.00 | 0 | 0 | 0 |
| duplicate submission | baseline | 24/24 | 48 | $0.48 | 24 ($0.24) | $0.24 | 0 | 0 | 24 |
| 24 concurrent, budget 12 calls | controlled | 12/24 | 12 | $0.12 | 0 | $0.00 | 0 | 0 | 0 |
| 24 concurrent, budget 12 calls | idempotent | 24/24 | 24 | $0.24 | 0 | $0.12 | 0 | 0 | 0 |
| 24 concurrent, budget 12 calls | baseline | 24/24 | 24 | $0.24 | 0 | $0.12 | 0 | 0 | 0 |
| revoke while pending | controlled | 5/24 | 5 | $0.05 | 0 | $0.00 | 0 | 0 | 0 |
| revoke while pending | idempotent | 24/24 | 24 | $0.24 | 0 | $0.00 | 19 | 19 | 19 |
| revoke while pending | baseline | 24/24 | 24 | $0.24 | 0 | $0.00 | 19 | 19 | 19 |

The controlled arm completes 5/24 in the revocation scenario because five candles were **admitted before** the revocation cutoff and are allowed to settle under the stated semantics. This is not a control failure; post-revocation admissions are zero.

### A.2 3-asset workload (BTC / ETH / SOL, $0.001 each, task budget $0.005; concurrency budget $0.002)

| Scenario | Arm | Completed | Settled | Spent | Duplicate charges | Overspend | Post-revoke admissions | Late settlements | Human interventions |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| normal | controlled | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| normal | idempotent | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| normal | baseline | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| lost response (BTC) | controlled | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| lost response (BTC) | idempotent | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| lost response (BTC) | baseline | 3/3 | 4 | $0.004 | 1 ($0.001) | $0.00 | 0 | 0 | 1 |
| timeout after settlement | controlled | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| timeout after settlement | idempotent | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| timeout after settlement | baseline | 3/3 | 4 | $0.004 | 1 ($0.001) | $0.00 | 0 | 0 | 1 |
| duplicate submission | controlled | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| duplicate submission | idempotent | 3/3 | 3 | $0.003 | 0 | $0.00 | 0 | 0 | 0 |
| duplicate submission | baseline | 3/3 | 4 | $0.004 | 1 ($0.001) | $0.00 | 0 | 0 | 1 |
| 3 concurrent, budget 2 calls | controlled | 2/3 | 2 | $0.002 | 0 | $0.00 | 0 | 0 | 0 |
| 3 concurrent, budget 2 calls | idempotent | 3/3 | 3 | $0.003 | 0 | $0.001 | 0 | 0 | 0 |
| 3 concurrent, budget 2 calls | baseline | 3/3 | 3 | $0.003 | 0 | $0.001 | 0 | 0 | 0 |
| revoke while pending | controlled | 1/3 | 1 | $0.001 | 0 | $0.00 | 0 | 0 | 0 |
| revoke while pending | idempotent | 3/3 | 3 | $0.003 | 0 | $0.00 | 2 | 2 | 2 |
| revoke while pending | baseline | 3/3 | 3 | $0.003 | 0 | $0.00 | 2 | 2 | 2 |

**Metric definitions**

- **Settled**: number of merchant settlements recorded for the task.
- **Duplicate charges**: a logical request settled more than once; the figure in parentheses is the duplicated amount.
- **Overspend**: `max(0, settled − task budget)`.
- **Post-revoke admissions / late settlements**: admissions and settlements whose sequence number is greater than the revocation sequence number.
- **Human interventions**: one per affected logical request, counted once for any of: a duplicate settlement for the same request; a settlement with no delivered data; an unresolved `FAILED` / `UNKNOWN` / `RECONCILING` request; a payment made after the system ignored revocation. Deliberate budget denials and the user’s own revocation decision do not count. The breakdown is in `reports/benchmark*.json` under `humanInterventionBreakdown`.

**Key reading**

- Under normal conditions, all three arms are identical. The difference appears only when execution is interrupted.
- **Idempotency** accounts for the lost response, timeout and duplicate rows: the idempotent arm matches the controller at zero duplicates, while the baseline creates 5, 5 and 24 duplicate charges on the 24-candle workload.
- **Budget control** accounts for the concurrency row: the idempotent arm and the baseline both overspend $0.12, while the controller stops at 12/24. Completing fewer calls is **not worse budget control**; the budget deliberately rejects the other 12 before payment.
- **Revocation** accounts for the revocation row: the idempotent arm and the baseline both admit and settle 19 payments after revocation, while the controller has zero. The controller’s 5/24 completion is the pre-cutoff work finishing, not post-revocation spending.

### A.3 Seeded repeated sample (3-asset workload, 5 repetitions, `faultRate=0.5`, `seed=7`)

The repeat layer writes `reports/benchmark-repeated.json`; the full per-repetition records and summary are in that file. The table below shows means and sample standard deviations over five repetitions.

| Scenario | Arm | Payments (mean ± sd) | Duplicate charges (mean ± sd) | Overspend mean | Post-revoke mean | Interventions mean |
|---|---|---:|---:|---:|---:|---:|
| normal | baseline | 3 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |
| normal | controlled | 3 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |
| lost response | baseline | 4.4 ± 1.14 | 1.4 ± 1.14 | $0.0002 | 0 | 1.4 |
| lost response | controlled | 3 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |
| timeout after settlement | baseline | 4.4 ± 1.14 | 1.4 ± 1.14 | $0.0002 | 0 | 1.4 |
| timeout after settlement | controlled | 3 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |
| duplicate submission | baseline | 4 ± 0 | 1 ± 0 | $0.00 | 0 | 1 |
| duplicate submission | controlled | 3 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |
| 3 concurrent, budget 2 calls | baseline | 3 ± 0 | 0 ± 0 | $0.001 | 0 | 0 |
| 3 concurrent, budget 2 calls | controlled | 2 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |
| revoke while pending | baseline | 3 ± 0 | 0 ± 0 | $0.00 | 2 ± 0 | 2 |
| revoke while pending | controlled | 1 ± 0 | 0 ± 0 | $0.00 | 0 | 0 |

This sample demonstrates the statistics layer, not the final experiment set. It uses the 3-asset workload and omits the idempotent arm for brevity; that arm matches the controller on duplicates and matches the baseline on overspend and revocation. Deterministic scenarios show zero variance by construction; only the seeded fault rate varies the lost-response and timeout rows.

---

### A.4 Data provenance

| Workload | Source | Provenance |
|---|---|---|
| 3-asset (BTC / ETH / SOL) | **Synthetic / mock** fixtures hardcoded in `server/data.js` | `source: synthetic`, snapshot `demo-2026-11-14`; teaching values, not exchange data |
| 24-candle (BTC) | **Real historical** Binance BTCUSDT 1h klines, frozen | 168 candles, 2026-11-07 → 2026-11-13, fetched 2026-11-14T06:24:13Z; raw SHA-256 `252dd98d…`, normalized `b1d24031…`; raw file `fixtures/raw-binance-btcusd-1h-2026-11-07_2026-11-13.json` |

Neither workload calls a live market-data API at runtime. The merchant and the agent serve the same fixed fixtures. The 3-asset values are not suitable for price conclusions. Full provenance and verification commands: [codes/DATA.md](codes/DATA.md).

## Appendix B — Real x402 Runs on Base Sepolia

Section B.1 **predates the merge** and is evidence for the Codes prototype wallet that the merged build now uses. Section B.2 is live acceptance on the merged build itself. Because the live adapters changed in the merge (deterministic nonce, authorization probe, unified engine), fault scenarios must still be repeated on `codes/`.

### B.1 Codes prototype wallet (now configured in the merged build)

| Role | Address |
|---|---|
| Payer | `0x15d312e112a882dF8c5DD6409A85476c6A2726b8` |
| Merchant (`payTo`) | `0x2fe546Aae56c52B68FEF54613928e61FBCf9c9dC` |

| Run | Result | Tx |
|---|---|---|
| `real:smoke` | HTTP 200; payer 20 → 19.99; merchant 0 → 0.01; replay has no new tx | `0x30dba9397f313ae8d286fdd05d9dc4c161673e065874d20da95221b2036aa994` |
| `real:broker` | `DELIVERED`; ledger spent $0.01; one payment | `0x26ef58f2f3e0f525ac2a7ca6546035c5344f97e24e82baa17d316be56955dc6e` |
| `real:faults:onchain`, normal | `DELIVERED` | `0xa89375e2448478c2eae12d7b9485a476e3fc4c2ab3dc25ad3779f38d941075e1` |
| `real:faults:onchain`, drop after settle | `DELIVERED (replayed)`; one settlement | `0x77bd5d708ff1a40da0fc30f6e31cfbb427b2c298bc00239f1460d5a9292ac3fd` |
| `real:faults:onchain`, timeout after settle | `DELIVERED (replayed)`; one settlement | `0xc2b8481d6daf3a67ea21f233473dafcb8403655d60773d5437866a24775b3e5f` |
| `real:faults:onchain`, duplicate submission | both delivered; one settlement | `0xe741d2030e64dd1ff565933102cf11f117292b14ce1cea89e113125cfe7d0e68` |

All transactions have receipt status `0x1`. Full record: [codes/reports/real-run-codes-prototype.md](codes/reports/real-run-codes-prototype.md).

The merged `.env` now uses this payer/merchant pair, and `npm run live:preflight` reports it as funded and ready. These six runs executed the pre-merge Codes code, so they are wallet evidence, not acceptance of the merged build; the merged build’s own acceptance is B.2.

### B.2 Merged-build live acceptance (16 November 2026, current wallet)

Two BTC normal tasks ran through the merged engine with the `controlled` strategy: one with the scripted planner, one with the real Qwen (`qwen-plus`) agent. Both completed with one payment each.

| Run | Task | Result | Tx |
|---|---|---|---|
| Scripted | `2caa6831-c30d-45c5-b283-77910eb3eb0d` | completed; 1/1 BTC; $0.001; reservation 0 | `0xe505df7f7dae8080473251c31be160243cdad739926cdba7067b1136988c5ebd` |
| Qwen (`qwen-plus`) | `1794128d-f407-471f-b59f-383b607987b9` | completed; 1/1 BTC; $0.001; tool call `get_market_data(BTC)` | `0xdba31964bfb285d0339a858cad42920cb564530f6208dbf504e9655a17ad41c7` |

Both payments were independently verified with `rpc_transfer_log`: one unique Transfer from `0x15d3…26b8` to `0x2fe5…c9dC`, 1000 micros each, at blocks 59467925 and 59469869.

Structured records: [codes/reports/merged-live-acceptance.json](codes/reports/merged-live-acceptance.json) and [codes/reports/merged-live-llm-acceptance.json](codes/reports/merged-live-llm-acceptance.json). These runs cover the normal path only. A six-scenario live-acceptance harness (`npm run live:acceptance`) is implemented, but the fault matrix and the 24-candle workload have not yet been executed on chain.

**What is real in these runs**

- Real private keys, ECDSA signatures and EIP-712 typed data.
- Real EIP-3009 `TransferWithAuthorization` on the official test USDC contract.
- Real facilitator verify/settle, real block inclusion, real balances and nonce state.

**What remains simulated**

- Base Sepolia is a testnet; the USDC has no monetary value.
- Market data is fixed: the 3-asset workload is synthetic; the 24-candle workload is real historical Binance data, frozen and checksum-pinned. Neither is a live feed.
- The merchant is our own Express service, not a third-party paid API.
- Faults (drop / timeout) are deliberately injected by our test server.
- Revocation was not executed on chain in any of these runs; it is covered only by the simulated matrix and integration tests.
- The analysis is deterministic; the optional Qwen agent only proposes purchases, and the broker still enforces every control.

---

## Appendix C — Fee Boundary, Mandate and Budget vs Record

The supervisor asked for service fees, trading principal and network fees to be treated separately. The current task budget covers **service fees only**:

| Category | Counted against task budget? | Treatment |
|---|---|---|
| Market-data service fee | Yes | Reserved before signing, settled, then counted |
| Trading principal (simulated swap) | No | Record only; would need a separate max-notional limit |
| Network fee / gas | No | Record only; in the `exact` scheme used here the facilitator pays gas |

The prototype uses x402 `exact`. Batch Settlement would change the gas and refund model (pre-funded channel, cumulative vouchers, batched redemption); adopting it is future work.

This keeps the metrics clean: a $100 simulated swap would swamp a $0.24 data budget, and variable gas would make duplicate-charge amounts hard to interpret.

A budget is a **pre-payment control**; a record is **post-payment evidence**. Only active and settled reservations count against the task budget. A reservation is released only when the payment is definitively not settled; an `UNKNOWN` payment is never released, because that could let concurrent requests overspend.

The merged mandate has three limits, all enforced by the controller:

| Limit | Default | Scope |
|---|---|---|
| Per-call cap | Price of one unit | One request |
| Task budget | $0.005 (3-asset) / $0.24 (24-candle) | One task |
| Daily cap | 100 USDC | All tasks sharing a `mandateId`, same day, `spent + reserved` |

The daily cap is deliberately wide so that a benchmark suite does not block itself; lowering it demonstrates denial. Expiry and cryptographic signing are not enforced yet and are listed as in-progress work.

---

## Appendix D — Likely Questions

**“Is this a real transaction?”**

Yes for the runs listed in Appendix B: real Base Sepolia transactions, verifiable on Basescan. B.1 is the pre-merge Codes prototype wallet; B.2 is the merged build’s own two runs (scripted and Qwen). The 36-run matrix in Appendix A is a deterministic simulation used for repeatable fault testing. A six-scenario live-acceptance harness is implemented, but the fault matrix and the 24-candle workload have not yet been executed on chain.

**“What changed in the merge?”**

The teammate’s AgentPay Lab is the base: Web console, Express API, SQLite persistence, independent merchant and 66 tests. From the prototype we added the deterministic EIP-3009 nonce, `authorizationState` reconciliation, per-call/daily mandate limits, the 168-candle Binance fixture and workload, and intervention classification. The merged tree is pure JavaScript, passes 93 tests, and is now self-contained; the original trees were removed after the needed evidence was archived. The P0 layer adds seeded repeated experiments, a six-scenario live acceptance harness and reconciliation of unknown settlements.

**“Why two workloads?”**

The 3-asset workload is fast, matches the Web console’s default and is cheap to demo. The 24-candle workload matches the motivating failure, makes duplicate and overspend amounts visible, and shows that repeated interruptions accumulate rather than disappear in rounding.

**“Why not just use wallet session keys?”**

Session keys cap spend, but they do not know whether a request succeeded. x402 V2 sessions make repeat calls cheaper, not task-aware. Our broker links budget to request state and reconciles lost responses, which is what prevents duplicate payment and supports task completion.

**“Hasn’t x402 already moved beyond per-transaction payments?”**

Yes. The payment layer has evolved:

| Date | Mechanism | What it solves | What it still does not solve |
|---|---|---|---|
| May 2025 | x402 v1 | HTTP request-level payment | cross-call task budgets and fulfillment |
| December 2025 | x402 V2 | extensible payments, wallet-based identity, reusable sessions | task-completion conditions and disputes |
| May 2026 | Batch Settlement | pre-funded channel, cumulative vouchers, batched settlement, refunds | end-to-end task fulfillment guarantees |

Batch Settlement explicitly separates payment authorization from settlement. But its documentation covers authorization, verification, claiming, settlement and refunds, not whether a multi-step task was delivered, whether the output is acceptable, or how to recover a lost response at the task level. Those are task-layer questions; our broker adds that layer on top of x402.

Sources: [x402 V2 launch](https://x402.org/x402-v2-launch/), [Batch Settlement announcement](https://x402.org/x402-batch-settlement/), [Batch Settlement docs](https://docs.x402.org/schemes/batch-settlement).

**“Why is there no chargeback?”**

The `exact` scheme used here has final settlement. Batch Settlement adds channel-level refunds, but a refund still does not decide whether the task was delivered. Our contribution is the task-level audit trail and reconciliation state machine, not a refund mechanism.

**“Is the agent an LLM?”**

By default, no. Experiments use a scripted planner so payment behaviour is reproducible. An optional real Qwen (`qwen-plus` through Bailian’s OpenAI-compatible endpoint) can drive a multi-round tool loop against `get_market_data`: assets are whitelisted, up to six rounds are allowed, and the broker — not the model — enforces budget, nonce and revocation. The LLM path is limited to the 3-asset normal scenario.

**“What is the biggest remaining risk?”**

A merchant row without a stored payer/nonce still fails closed; rows with the deterministic authorization can now be reconciled from the chain. The authorization probe is read-only, so `used=false` cannot prove a payment was never submitted and the reservation is preserved. The mandate is enforced by the broker rather than a signed on-chain object. The default experiment is a single deterministic run; repeated runs need `--fault-rate` to produce variance.
