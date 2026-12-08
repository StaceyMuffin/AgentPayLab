# 请求、支付与任务状态机

## English Summary

This document specifies the state machines that govern task execution, logical payment requests, payment authorizations, and mandate revocation in AgentPay Lab, and it maps every state name to the corresponding implementation in `server/engine.js`, `server/adapters.js`, and `server/live-merchant.js`. A task moves from `queued` through `running` to a terminal outcome of `completed`, `partial`, `failed`, or `revoked`, with an `interrupted` state that exists solely so a restarted process can resume work. A logical request is admitted only when budget, spending caps, and the mandate all pass; it then signs and submits an x402 authorization, and it is explicitly distinguished from `unknown`, an uncertain state that is not a failure because payment may already have settled while the receipt or data never reached the buyer. The rules are conservative throughout: an `unknown` request retains its budget reservation and must never be re-signed, re-admitted, or assigned a new payment ID, and `recoverTask` only works on existing `unknown` requests by reusing the original authorization, admission record, and reservation, remaining `unknown` if recovery fails. Authorization records are persisted before transmission, and the merchant rejects replays by matching the payment ID together with a full payload fingerprint, so a retry of the same authorization returns the original result rather than settling twice. Revocation stops new requests from being admitted but does not claw back USDC already transferred, and settled payments that complete after revocation are reported separately as `lateSettlements`. Budget is reserved atomically via SQLite `BEGIN IMMEDIATE` before admission, `merchant_payments` and `client_receipts` are treated as distinct facts, and reconciliation of `unknown` requests or merchant `pending` rows only fills in on-chain authorization state, failing closed when payer or nonce is unavailable.

---


本文件对应老师反馈中的「请求与支付状态图」。状态名与代码一致：`server/engine.js`、`server/adapters.js`、`server/live-merchant.js`。

## 1. 任务（Task）

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running
    running --> completed : all units delivered
    running --> partial : some units delivered
    running --> failed : no unit delivered
    running --> revoked : revoked_at is set
    running --> interrupted : process restart
    interrupted --> running : recoverTask / resume
    completed --> [*]
    partial --> [*]
    failed --> [*]
    revoked --> [*]
```

## 2. 请求（Request，逻辑请求）

```mermaid
stateDiagram-v2
    [*] --> created
    created --> admitted : budget, caps and mandate pass
    created --> blocked : budget / cap / revocation deny
    admitted --> paying : sign and submit x402 authorization
    paying --> completed : settlement and data accepted
    paying --> unknown : response lost, timeout, or outcome uncertain
    paying --> failed : known not submitted
    unknown --> completed : recovery with the original authorization
    unknown --> unknown : recovery fails or remains unresolved
    blocked --> [*]
    completed --> [*]
    failed --> [*]
```

关键边界：

- `unknown` 不是失败：付款可能已经结算，只是买方没有拿到回执或数据。
- `unknown` 保留预算预留；不得重新签名、重新准入或换一个新的 payment ID。
- `recoverTask` 只处理已有的 `unknown` 请求，复用原授权、准入记录和预留；恢复失败仍保持 `unknown`。
- 基线策略重试会生成新的 payment ID；仅幂等和完整控制器复用同一逻辑请求。

## 3. 支付授权记录（Authorization）

```mermaid
stateDiagram-v2
    [*] --> signed : EIP-3009 authorization signed and persisted
    signed --> submitted : HTTP request with PAYMENT-SIGNATURE
    submitted --> completed : settle receipt and data accepted
    submitted --> submitted : response lost / outcome ambiguous
    completed --> [*]
```

- 授权先持久化、后发送；发送后崩溃或丢响应会留下模糊状态，不能据此重签。
- 恢复时复用原 `PAYMENT-SIGNATURE`；链上 `authorizationState(nonce)` 只用于判断授权是否已被使用，`used=false` 不能证明付款未提交。
- 商户侧以 payment ID + 完整 payload fingerprint 防重放；同授权重试返回原结果，不二次结算。

## 4. 撤销与准入截止

```mermaid
stateDiagram-v2
    [*] --> active : verified mandate
    active --> revoked : signed RevokeMandate (epoch + 1)
    active --> expired : validBefore passed
    revoked --> [*]
    expired --> [*]
```

- 撤销是**新请求准入截止点**，不是撤回已经转账的 USDC。
- 撤销前已 `admitted` 或已经在途的付款可以完成；这些会作为 `lateSettlements` 单独报告。
- 撤销后新建的任务/请求会被 `blocked` 或被 mandate 校验拒绝。

## 5. 与预算/对账的关系

- 预算在 `admitted` 之前以 SQLite `BEGIN IMMEDIATE` 原子预留；`blocked` 不产生付款。
- `merchant_payments` 是商户已结算证据；`client_receipts` 是买方已确认回执；两者不是同一事实。
- `unknown` 请求的对账只补齐链上已使用授权或已知回执，不自动标记数据已交付。
- 商户 `pending` 行可由 `reconcilePending()` / `POST /reconcile` 用链上授权状态对账；缺少 payer/nonce 时继续 fail-closed。
