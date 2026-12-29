# ADR 0029: Seller keeps an unused channel one hour before idle close

- Status: Accepted
- Date: 2026-12-19
- Owners: Gyblos maintainers
- Amends: [ADR 0020](0020-buyer-default-channel-lifetime.md), its seller idle
  close paragraph, for channels that never served a request
- Amended by: [ADR 0088](0088-full-seller-closes-a-quiet-channel.md), when every
  place of the seller is taken

## Context

The desktop app prepares a paid payment channel as soon as a paid model is
picked (ADR 0017). A buyer that picks a model, reads, and only then asks can
leave that channel without a request for longer than 10 minutes. The seller then
closes it as idle, refunds it in full, and does not tell the buyer.

The 10-minute idle close (`BATCH_SESSION_DEFAULTS.idleMs`) protects channels
that carry work: it finalizes what was served. A channel that never served a
request has nothing to finalize, so waiting longer only holds a deposit that
nobody has used.

## Decision

An unused open channel closes after one hour without activity, and used channels
keep the 10-minute idle rule.

- A channel is unused when no request was ever reserved on it: `requests` and
  `releasedRequests` are both empty, and `cumulativeAtomic` is `0`. A request
  that was reserved and later released leaves a record, so that channel is used.
- An unused channel waits `BATCH_SESSION_DEFAULTS.unusedIdleMs` (one hour,
  3600000 ms). The close is unchanged: full refund, no charge.
- Used channels keep `idleMs` (10 minutes) and today's conditions, including the
  zero-request close after every request was released, the 0.01 USDC threshold
  and unsigned work.
- `unusedIdleMs` is a seller option, validated like `idleMs`.

## Consequences

- An unused channel holds its deposit up to one hour instead of 10 minutes. The
  buyer's own idle-deposit release (ADR 0016) is unchanged and frees a channel
  only when another seller needs the balance.
- A buyer that prepares a channel and sends within an hour keeps it.
- Each unused open channel holds one of the seller's open session slots
  (`max_sessions`) for up to an hour instead of 10 minutes. One buyer NodeId
  holds one slot, so 16 NodeIds can fill the default and refuse new sessions.
  Holding a slot for an hour takes one channel instead of six. This trade-off is
  open for the founder's review; the window itself was decided on 2026-12-19. A
  per-source cap on unused channels, or a smaller share of `max_sessions` for
  them, is an option.
- An unused open channel counts toward the buyer's `max_channels` for up to an
  hour. A buyer that retires one keeps its deposit locked until the seller's
  idle close settles it. A renewal with that seller is refused while the retired
  generation stays in the buyer's history, unless the current generation, with
  that same seller, is unsigned or its opening is proven absent.
- The buyer frees idle deposits only on demand. One buyer value depends on the
  10-minute seller close: the channel refresh between questions stops before it
  ([ADR 0040](0040-warm-paid-requests-without-chain-reads.md)).
