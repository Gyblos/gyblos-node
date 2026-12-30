# ADR 0110: Bound funded inference separately from channel administration

- Status: Proposed
- Date: 2026-12-28
- Owners: Gyblos maintainers
- Scope: Experimental concurrent block sessions over native Iroh.

## Context

The [signed window](0109-channel-capacity.md) permits concurrent generations.
The buyer still prepares, confirms an existing deposit and executes each
request. Charging all three streams to the administrative query bucket can
exhaust it before a seller with free slots sees the request. Waiting for a query
token occupies a bounded control connection.

## Decision

Use a bounded frame budget for launches on an established session/7 channel.
Keep the ordinary control bucket for everything else.

The seller must recognize the authenticated remote peer and an open, unexpired
channel from its own financial state. Neither the ALPN nor a client assertion
establishes funding. Hold a transport slot before reading. Charge a provisional
frame before decoding. Per rate window, allow at most three frames times the
smaller of the paid request limit and the available width plus credited
deliveries. Bound all peers together by three times the global request limit.
The width cannot exceed the seller's configured transport or generation
capacity. Preserve debt across reconnects and peer eviction. A malformed frame
spends its credit. No credits grant an inference, reservation or charge.

Recheck the binding after parsing. Only PREPARE, OPEN and EXECUTE for the
current channel and matching offer width can use a launch credit. Existing
signature, quote, time, access, slot, rate, balance and replay checks still
apply. Use ordinary admission for control traffic, recovery, a different binding
or exhausted credits. A successful control admission returns any provisional
frame once in its own period. Keep ordinary control waiters bounded by the
previous connection limits. Keep the original ingress deadline and the
negotiated width when a transport slot becomes free. Never resend a request.

The native transport can return bidirectional stream credit in batches. With a
one-to-one mapping, two completed calls per launch can leave some execution
streams waiting for another response before they can even open. Allow one spare
QUIC stream credit per seven window positions, rounded up, only on a concurrent
session. For 500 positions advertise 572 credits. This is a bounded allowance
measured with the pinned native transport, not a guarantee from QUIC. Size the
receive window in bytes from the original width. Keep the same pre-read peer
limiter, single waiting handoff and seller execution slots. Recheck the
[native barrier](../../tests/batch-window-streams-native.test.ts) on upgrades.

For an explicit window wider than 32, keep a single serialized financial writer.
Bound outstanding block reservations and warm launch checks together by the
validated width. Ordinary work retains its separate 32-position limit. At
smaller widths the two share the existing limit. The first deposit and unrelated
recovery operations never receive the larger queue. A pending opening replay
must match the current channel before its observations can use the window.
Before the first reservation the seller can recognize a confirmed replay by its
exact opening payload. Give active block releases a separate allowance up to the
same width with one position per eligible request. Duplicate or unrecognized
calls still compete for ordinary admission. A slot only allows the existing
operation to run. Recheck the financial state, ownership, signature and
deadlines as before.

For a negotiated width from 2 through 128 without an explicit override, target
the first certified output prefix at eight tokens. Larger windows keep the
uniform 64-token target. This conservative cutoff is the largest tested width at
which both engines completed the early-prefix workload. It is a policy on the
negotiated width, independent of the current number of active calls. Subsequent
targets remain 64 tokens beyond the approved count. Never split an indivisible
prefix or relax the terminal seal. The buyer still verifies and signs the
approved amount before exposing text to the caller. Sequential channels keep
their existing policy.

## Consequences

A shorter first block can add a signature and durable writes per request.
Measure both first text and full completion, including tail latency. A buyer
that cancels after the first delivery owes the verified input and prefix. An
explicit block target keeps the prior uniform cadence available for comparison.
No wire, deposit, journal or seller quota defaults change. A width alone cannot
promise throughput. The per-minute budget, quote lifetime, engine capacity and
signing backlog remain independent limits. See the
[benchmark](../channel-concurrency-lab.md#direct-and-iroh-benchmark).
