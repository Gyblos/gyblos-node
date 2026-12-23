# ADR 0046: A buyer's next request releases the one it never signed

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers

## Context

A channel runs one request at a time. When a buyer cancelled a paid answer, or
its connection or program ended, the seller kept that request unaccepted and
refused every later one with `PAYMENT_SESSION_BUSY`. Only closing the channel
freed it, which costs a transaction and a new deposit.

## Decision

The seller releases an unaccepted request when the same authenticated buyer
reserves its next one, in the same journal write. A buyer journal cannot begin a
request while an earlier one is unacknowledged, and it can only drop an earlier
one that it never signed. The next request is therefore proof that no approval
is on its way.

A request with an accepted payment or block, or whose generation is still
running in this process, is never released. Released identifiers stay single-use
and count toward the channel's request limit.

## Consequences

- The next question is answered on the same channel, with no new deposit.
- Channels an earlier version left busy recover, and earlier buyers benefit
  without an update.
- An updated buyer cannot free a channel held by an earlier seller; that seller
  has to update, or the channel has to close.
- A block answer cut after a paid block still closes its channel.

## Alternatives considered

- Release as soon as the connection closes. An approval may still be on its way.
- Release at seller startup or after a delay. Neither proves that the buyer
  signed nothing.
- A new release message. Earlier buyers would stay blocked.
