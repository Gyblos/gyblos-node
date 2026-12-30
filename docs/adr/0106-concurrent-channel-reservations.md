# ADR 0106: Bound concurrent reservations and serialize cumulative approvals

- Status: Proposed
- Date: 2026-12-27
- Owners: Gyblos maintainers
- Scope: Whole-request payment adapter and isolated concurrency tests.

## Context

A shared channel has one cumulative signed amount. Independent generations can
finish in either order. Two approvals computed from the same base could underpay
a seller. Superseding an outstanding request can lose a live hold. The shipped
sealed block stream also owns a peer lease while it executes.

## Decision

Allow bounded parallel whole-request reservations only by explicit adapter
opt-in. Keep one outstanding bill and one cumulative writer per channel. Leave
shipped transport profiles sequential. Both owners persist their own limit and
require the same local setting on reopen. A missing field retains the original
single-flight record. The harness agrees on the smaller peer limit and
authenticates both endpoints before sending work.

Admit only when committed charges plus all outstanding maxima including the
candidate fit the confirmed deposit. Limit outstanding work to 32, leaving room
for 64 retained accepted and 32 released entries in the 128-entry journal.
Serialize admission and finalization around each approval. Match the exact
remaining reservation at acknowledgement. A rejected busy finish must keep the
execution live so the owner can finish it after the previous ACK.

## Consequences

Confirmed zero work releases only its request. An unresolved signature,
recovered unsigned hold or divergent journal does not authorize new spending.
Preserve
[seller-scoped uncertainty](0050-payment-in-doubt-blocks-one-seller.md). Expiry
and observed chain closure still take precedence over idle timers. The separate
SQLite experiment can stage larger groups. Shipping those groups requires
independently verifiable line attribution and recovery across both hosts. No
signed domain or public capability changes here.

See [local validation](../channel-concurrency-lab.md).
