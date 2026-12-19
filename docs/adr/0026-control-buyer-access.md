# ADR 0026: Negotiate buyer access before signing a quote

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

Existing control peers reject unknown fields. Buyers can use free inference or
open and reuse a paid channel. Closing or reconciling that channel must remain
possible when the buyer session expires.

## Decision

- Require the seller to request a node-bound access proof before the buyer sends
  one.
- An authenticated seller peer challenges a version 1 quote request by its
  request ID. Only then does the buyer present the session proof in a version 2
  envelope. The buyer remembers a bounded set of challenging peers for that
  session.
- The seller checks the access proof locally against its trusted issuers and the
  authenticated Iroh peer. The signed offer records only a successful access
  decision and expires by the proof deadline. The request digest covers the
  inner quote request, keeping session material out of receipts and journals.
- A seller enforcing this policy requires the signed decision for free and paid
  inference, channel preparation and opening. Existing financial recovery uses
  its original authorization checks.

## Consequences

The first quote with a challenging seller adds one control round trip. Public
catalog and presence reads stay unchanged. Older sellers continue to receive
ordinary version 1 requests. Older buyers cannot obtain new quotes from an
enforcing seller. Upgraded buyers must land before enforcement. A disconnected
seller can verify a proof until it expires, so revocation is bounded by its
lifetime. Rotation needs overlapping issuer keys until older proofs expire.
