# ADR 0024: Keep request timing in the diagnostic envelope

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

A buyer chat request crosses catalog reads, quotes, channel checks, a channel
open, dispatch, the first byte, generation and close. When a request is slow,
nothing said which of these took the time. The timing has to be content-free,
must never change the request, and must not alter the signed receipt, whose
canonical bytes are fixed by golden vectors.

## Decision

- Each buyer chat request seals one optional `timing` block in its existing
  `buyer-http` diagnostic record. `DIAGNOSTIC_FORMAT.schema` does not change.
  The parser keeps only the known fields, so a reader that does not know
  `timing` drops it.
- The signed buyer receipt's `observed` block is not extended. A timing field in
  a receipt changes the protocol and its golden vectors, so it needs its own
  protocol decision.
- The writer emits only closed values. Phases, step codes and relay labels come
  from catalogs owned by `packages/runtime/src/constants.ts`, and the parser
  rejects any other value. The transport is written from the transport route
  constants; the parser checks only its token syntax, because `runtime` cannot
  import `transport-iroh`. A relay is the position of its URL in the built-in
  relay list, so no URL is recorded.
- A timing keeps at most 24 steps. The first 20 recorded steps are kept, and
  `dispatch`, `first-byte`, `generation` and `close` use the last four places
  when present. The parser accepts a timing block of up to about 2.9 KB (2897
  bytes measured, every step at its widest value and an 80-character transport
  token); the buyer writes at most about 2.0 KB, and a typical paid block is
  about 0.5 KB. Either way the block fits the 4096-byte private log record
  budget, which the other record fields share. The queue, storage and drain
  limits of the private log still apply.
- A timer that cannot read its clock seals to no timing. Diagnostics never throw
  into a request.

## Consequences

- The receipt cannot show where a request spent its time. A protocol change
  would be needed to add that, and it is not part of this decision.
- Successful requests are recorded only at the `debug` diagnostics level. Failed
  requests carry their timing at the default `warn` level.
- A failover with more than 20 recorded steps keeps only the first 20 of them.
  Raising the record budget would change `PRIVATE_LOG_LIMITS` and is a separate
  decision.
- The command line's `--timing` reads the same timer output, so its summary has
  the same bound.
