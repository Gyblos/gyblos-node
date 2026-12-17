# ADR 0013: Check unsent openings at buyer start and keep pending deposits out of the held total

- Status: Accepted
- Date: 2026-12-16
- Owners: Gyblos maintainers

## Context

A channel opening whose deposit never landed stayed counted in **In open
channels** and **Total**, and blocked its seller once its terms expired. The
absence proof of [ADR 0011](0011-finalized-failed-opening-proof.md) can prove
such an opening absent. This decision runs it at buyer start as well.

## Decision

- The buyer runs the ADR 0011 absence proof for openings that are marked sent.
  At start, it covers only openings with no request left. When that seller is
  picked, it covers openings whose request is not active: marked ones, and
  recorded-absent ones that still hold a request. It skips a seller the buyer
  has retired. A failure is recorded and does not change admission, payment or
  deadlines.
- A release is refused if a request began after the entry was read.
- A deposit is counted only when it is no longer pending. The local listing
  carries this as `depositPending`.

## Consequences

- The buyer does not read the chain to list channels, so the held figure can
  read low for a short time while a channel opens.
- Some unfinished openings are not covered by this check and stay listed. Issue
  #1359 tracks them.
