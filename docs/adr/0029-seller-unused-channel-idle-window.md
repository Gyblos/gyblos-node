# ADR 0029: Seller keeps an unused channel one hour before idle close

- Status: Accepted
- Date: 2026-12-19
- Owners: Gyblos maintainers
- Amends: [ADR 0020](0020-buyer-default-channel-lifetime.md), its seller idle
  close paragraph, for channels that never served a request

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
- An unused channel holds one of the seller's open session slots
  (`max_sessions`) for up to an hour instead of 10 minutes.
- An unused open channel counts toward the buyer's `max_channels` for up to an
  hour, and a buyer that retires one waits up to an hour for the seller's idle
  close.
- No buyer code assumes the 10-minute seller close; the buyer frees idle
  deposits only on demand.
