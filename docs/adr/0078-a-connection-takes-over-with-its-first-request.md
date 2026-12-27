# ADR 0078: A new paid connection takes over with its first request

- Status: Accepted
- Date: 2026-12-27
- Owners: Gyblos maintainers
- Extends: [ADR 0070](0070-ask-again-when-a-question-is-cut-unread.md), which
  asks again after the cut that this record avoids

## Context

The seller keeps one data connection per buyer. A new one closed the previous
one at once when no request was being served on it.

While a seller is off, a buyer with a question in doubt tries to reach it every
few seconds and gives up on each try. The Iroh binding cannot cancel an attempt,
so the old attempts connect one after another in the seconds after the seller
comes back. The buyer closes each of them without sending anything, but the
seller had already closed the good connection because of it.

ADR 0070 asks again after such a cut, at most 3 times. Several old attempts can
cut the same question more often than that, or cut the retry itself, and the
person then got `PAID_EXECUTION_INTERNAL_ERROR` from a seller that was working.

## Decision

A new paid data connection replaces the previous one only when it sends its
first request. Until then it waits, and the previous connection keeps working.

- A connection waits at most 30 seconds, the limit an idle connection has.
- At most 4 connections per buyer and 8 in total wait, with the same limits on
  streams and received bytes as any other. One more is treated as before: it
  replaces the idle connection at once. Other buyers can fill those 8 places,
  and then a late attempt can cut a question as it did before.
- A connection that is serving a request is still never replaced, except for a
  request that the buyer stopped.
- Stop notices and top-ups keep their own connections and their previous rule.

## Consequences

- Old connection attempts no longer cut a question when the seller has this
  change. With an earlier seller, ADR 0070 still applies.
- A buyer that ended without closing its connection still pays again at once,
  because its new connection sends a request as soon as it is open.
- A connection that waited and closed without sending anything does not count
  against the buyer's connections per minute. The limit on attempts per source
  address, checked before the handshake, still counts it.
- The seller can hold up to 8 connections more than `max_connections`.
