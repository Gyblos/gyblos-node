# ADR 0093: Select one signed execution profile per model

- Status: Proposed
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

Discovery verifies a single signed catalog for a seller. Requiring new fields in
every listing would make strict readers lose even models they can serve. A
seller's software version does not tell a buyer which contracts a particular
model supports. A capability discovered only after generation comes too late to
protect the user's budget.

## Decision

Advertise alternative execution profiles in a bounded list on each listing.
Select one during the existing offer exchange. The buyer asks for a profile it
knows and the seller signs the choice, the request digest and the catalog
digest. Both ends require an exact match. The first supported profile is
`base-v1`. Its pricing and settlement rules are unchanged.

An omitted list keeps the original catalog, query and offer encoding. Explicit
lists can contain unknown well-formed names. The verifier keeps the list intact,
including its order, when checking signatures. Selection filters individual
listings after authentication. The
[wire contract](../../packages/protocol/SPEC.md#model-execution-profiles)
defines the limits and errors.

## Consequences

- Upgraded readers can work with a seller that introduces additional profiles
  while continuing to honor the base contract. The first reader upgrade must
  precede publication of explicit lists. Existing sellers emit the original
  encoding.
- A name cannot authorize a new rate, extra usage fields or a different payment
  channel. Those need a separate contract and implementation on both ends. The
  base contract stays strict. Every published base price must be available to
  buyers selecting the base profile.
- This design keeps the current number of control exchanges. It does not add
  per-request payment operations. Existing quotes and channels retain their
  original terms. Future profiles must preserve recovery for earlier channels.
- A verified replacement can remove eligibility for a new purchase. A missing
  discovery response alone is insufficient evidence for that change. Recovery
  must still reach sellers excluded from new purchases.
