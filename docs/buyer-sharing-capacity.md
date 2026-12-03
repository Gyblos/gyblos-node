# Buyer sharing capacity

**Status: exploration with recommendations (issue #863).** Nothing here changes
behavior. This note states how much sharing one buyer can honestly carry today,
which constraints are accepted, which ones are worth designing away, and which
invariants no scaling proposal may weaken. It feeds the key, custody and
administration explorations ([buyer key evolution](buyer-key-evolution.md),
[custody models](buyer-sharing-custody.md),
[gateway administration](buyer-gateway-admin.md)) and coordinates with the node
performance and scaling track (#810) rather than repeating it.

## The constraints, from the code

| Constraint                    | Value                                                                 | Where                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Delegated keys per buyer home | 32, **including revoked keys**, for the life of the ledger            | `BUYER_API_KEYS.MAX_KEYS`; revocation only marks a key (`packages/node/src/buyer-api-keys.ts`)            |
| Unresolved key reservations   | 32 across all keys                                                    | The same constant bounds `pending` (`buyer-api-key-state.ts`, `buyer-api-keys.ts`)                        |
| HTTP chat admission           | 4 active or queued chats, owner and keys together                     | `FREE_BUYER.maxHttpRequests` (`packages/buyer/src/constants.ts`)                                          |
| Execution parallelism         | 1 with a single paid channel; 2 with a multi-seller pool or free only | `packages/buyer/src/free-startup.ts`, `TRANSPORT_LIMITS.maxConcurrent`                                    |
| Requests per payment channel  | 1 at a time                                                           | [payment-sessions.md](payment-sessions.md#multiple-sellers-and-shared-authority)                          |
| Channels in a pool            | 16, including retained closed ones                                    | Same                                                                                                      |
| Generations per seller        | 1 at a time; any active generation makes a seller busy                | #810, #803                                                                                                |
| Uncertain payment             | Blocks every key, owner inference and key creation until reconciled   | `assertReady` in `buyer-api-keys.ts`; [buyer-api-keys.md](buyer-api-keys.md#persistence-and-interruption) |
| Uncertain channel             | Blocks new free and paid requests across all sellers                  | [payment-sessions.md](payment-sessions.md#multiple-sellers-and-shared-authority)                          |
| Key limits                    | Lifetime spend: no reset or raise; optional immutable expiry          | [buyer-api-keys.md](buyer-api-keys.md#create-a-key)                                                       |

The 32-key ceiling is stricter than it looks. A revoked key stays in the ledger
with its usage, and no operation deletes a key, so a buyer home can issue 32
keys in its whole life. Revoke-and-recreate rotation therefore runs out.

## 1. The honest capacity of the thin-edge model

Fairness at the edge decides who waits; it cannot create execution capacity. A
buyer runs at most one request at a time on a single paid channel and two with a
multi-seller pool, and each seller runs one generation at a time. Remote clients
queue behind each other and behind the owner's own Desktop Chat and tools.

A derived envelope, until the load benchmark (#640) measures it:

| Mode                                        | Parallel requests | Requests per hour at 30 s each | At 60 s each |
| ------------------------------------------- | ----------------- | ------------------------------ | ------------ |
| Single paid channel (Desktop default today) | 1                 | 120                            | 60           |
| Multi-seller pool or free only              | 2                 | 240                            | 120          |

"30 s" and "60 s" are whole request durations including the buyer's pre-dispatch
work, which is currently about 9 to 10 seconds for a paid request (#774). A
coding agent that is actively working sends a request every few seconds to a
minute, so one busy agent can occupy a single paid channel on its own.

**Decision (recommended):** the sharing story for the gateway's first release is
"a few trusted clients who tolerate queuing": roughly up to five people, of whom
one or two are actively running an agent at the same time. Operators who share
should run the multi-seller pool (`totalDepositAtomic`) so that two requests can
run at once and Desktop Chat stops competing with keys for one channel (#659).
The gateway documentation states this envelope, and the edge's limits (two
in-flight requests per key, three for the edge, which keeps the buyer's fourth
slot for the owner) are sized to it
([buyer gateway](buyer-gateway.md#control-table)).

Anything beyond that envelope (teams, many agents, public service) is not a
sharing problem but the scaling program in #810, and it does not start in the
gateway project.

## 2. Key capacity

Lifetime spend limits with no reset suit the current model: a key is a fixed
allowance given to one person, optionally with a fixed expiry after which no new
reservation starts. Rotation (revoke, then create a new key) is the only way to
give more, and the 32-key lifetime ceiling makes rotation finite.

**Accepted:** lifetime spend limits, no raise. A limit that can grow after
issuing would make a leaked key worth more over time.

**Design away:** the lifetime ceiling on issued keys. A revoked key with no
unresolved reservation has no further obligation; its usage only needs to
survive as history and as a total. A buyer-side change can retire such keys into
an aggregate record (count and summed amounts) so their slots free up, while the
ledger's totals stay monotonic and the rollback protection is unchanged. A key
with any pending reservation can never be retired. This is proposed issue **C1**
below.

**Periodic budgets** (per day, week or month) are a change to ledger semantics:
counters that today never decrease would reset. Whether to adopt them is decided
in [buyer key evolution](buyer-key-evolution.md#4-budget-periods); the
recommendation there is to reject them for now and make rotation sustainable
instead.

## 3. The review-blocking problem

Today one uncertain paid request from any client pauses everything: every key,
the owner's own inference and key creation, until reconciliation proves the
outcome. With remote clients this becomes the dominant availability risk: one
remote client's interrupted connection at the wrong moment stops every other
client.

The block is not over-cautious at the level of a channel. Vouchers on a channel
are cumulative, so the next request on a channel whose last outcome is unknown
cannot be signed exactly. That is the reason one channel runs one request at a
time and why an uncertain channel cannot be used again before recovery.

Where it is wider than necessary:

- **Key ledger:** any unresolved reservation fails `assertReady` for every key,
  including keys whose requests would go to a different, healthy channel.
- **Pool:** an uncertain request on one channel blocks new requests across all
  sellers. Each channel's committed authority already counts its full deposit
  while it is uncertain, so other channels' accounting does not depend on the
  outcome.

Options considered:

| Option                                   | Verdict                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Isolate review per key                   | Rejected alone: a key's next request may land on the same uncertain channel, and channel exactness, not key identity, is what is unknown                                                    |
| Isolate review per channel, in pool mode | **Recommended for design (C2):** block only the uncertain channel and the reservations bound to it; other channels and keys continue, with the uncertain deposit still counted as committed |
| Single-channel mode                      | Accepted as is: with one channel there is nothing to isolate. The gateway documentation tells sharing operators to use the pool                                                             |
| Fewer uncertain outcomes                 | Continue the existing work: bounded automatic settlement checks after an interruption, and the payment-session fixes in #810                                                                |

Until C2 exists, the blast radius is documented honestly: one uncertain remote
paid request can stop the whole buyer, owner included, and the operator resolves
it locally ([buyer gateway](buyer-gateway.md#5-error-mapping)).

## 4. Concurrency scaling

Parallelism has two different sources, and only one of them is a safety
invariant:

- **One request at a time per channel is an invariant.** It follows from
  cumulative vouchers and exact per-channel ordering. It never changes.
- **Two requests per buyer, and one generation per seller, are conservative
  defaults.** They come from transport admission and seller readiness, not from
  payment exactness. Raising them belongs to #810: parallel independent seller
  channels (#802), explicit engine capacity (#803), transport limits derived
  from capacity (#804), and the channel capacity model beyond 16 channels
  (#806).

What raising them would mean for sharing: more parallel requests need more
channels (more sellers, or more capacity per seller), more committed deposit
across the pool, and fairness between keys at the buyer, not only at the edge,
once the owner's local clients also compete. The gateway project does not raise
any of these limits; it consumes whatever #810 delivers, and the edge's
admission cap follows the buyer's (`FREE_BUYER.maxHttpRequests`).

## 5. What must never change

Every capacity or scaling proposal keeps these invariants. A proposal that needs
to break one is rejected, not adjusted:

1. **Payment-session exactness.** A charge never exceeds a verified quote
   ceiling, vouchers are cumulative and signed in order, and one channel runs
   one request at a time.
2. **Durable reservation before dispatch.** A key's allowance is reserved and
   written durably before a request leaves the buyer, serialized so concurrent
   requests cannot reserve the same allowance.
3. **No retry after a possible send.** Neither the buyer nor the edge resends a
   request that may have reached a seller; only a provably unsent request may be
   retried.
4. **Uncertainty blocks until reconciled.** An uncertain outcome is never
   cleared, retried or hidden to restore throughput; isolating its blast radius
   (C2) narrows what it blocks but never skips reconciliation.
5. **Monotonic ledger totals.** Recorded usage never decreases, so a rolled-back
   ledger can be detected. Retiring keys (C1) aggregates usage; it never deletes
   it.
6. **One financial authority.** The buyer's ledger is the only one. No edge,
   console or workspace layer keeps budgets, holds or spending state of its own.

## Constraints accepted and to design away

| Constraint                                         | Decision                                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1 request per channel                              | Accepted permanently (invariant)                                                       |
| 1 to 2 requests per buyer, 1 generation per seller | Accepted for the gateway; raised only through #810                                     |
| 4 HTTP admissions                                  | Accepted; follows execution capacity                                                   |
| 32 lifetime keys (revoked keys count)              | Design away: **C1**                                                                    |
| 32 unresolved reservations                         | Accepted: far above the execution parallelism                                          |
| Whole-buyer review block                           | Design away in pool mode: **C2**; accepted for single-channel mode                     |
| Lifetime spend limits                              | Accepted; optional immutable expiry; see [buyer key evolution](buyer-key-evolution.md) |

## Proposed buyer-side issues

These are proposals for the founder to accept or reject; none is opened by this
note.

- **C1. Key ledger: retire revoked, settled keys.** Move a revoked key with no
  unresolved reservation into an aggregate record so its slot frees up, keeping
  totals monotonic and the ledger's rollback protections. Behavior change with
  ledger-format migration and tests.
- **C2. Isolate review to the uncertain channel in pool mode.** Block only the
  uncertain channel and its bound reservations; other channels and keys
  continue. Payment-session work under the payment-session workflow, with
  regression tests for exactness and authority accounting.
- **C3. Gateway documentation: sharing envelope.** State the envelope above and
  recommend the pool for sharing operators. Part of the gateway documentation
  work, not a separate code change.
