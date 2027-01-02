# ADR 0120: Free and paid models share the public gateway

- Status: Proposed
- Date: 2027-01-02
- Owners: Gyblos maintainers
- Amends: [ADR 0113](0113-open-gateway-free-buyers.md) and
  [ADR 0117](0117-purchased-credit-keeps-its-account.md), for running open
  registration and billing together

## Context

Open registration required billing to be off, so a person who signed up for free
models could never buy credit in the same account. The exclusion protected two
things: a free request could not reach a funded route, and a public account
could not lose purchased credit or block a seller.

## Decision

Open registration and credits are independent switches. `OPEN_SIGNUP` decides
who may enter, `CREDITS_ENABLED` decides whether prepaid credit works, and
`TOPUPS_ENABLED` decides whether it is on sale. None of them turns another on.

The model ID keeps selecting the route. A bare ID uses only the wallet-free
buyers and `managed/` uses only credit. No request moves from one to the other,
whether it fails, runs out of capacity or reaches a limit. An API key spends
credit only if its owner allowed it when creating the key. The Playground asks
for approval of the price before it sends a paid request.

These rules replace the protection that the exclusion gave:

- A public account keeps its purchased credit
  ([ADR 0117](0117-purchased-credit-keeps-its-account.md)).
- Free and paid models have separate daily allowances.
- A cancelled paid answer does not block the seller for other customers
  ([ADR 0118](0118-cancelled-paid-answers-finish.md)).
- Card purchases of an account are limited during its first 30 days.
- A request that makes its engine fail does not freeze an HTTPS seller
  ([ADR 0119](0119-customer-requests-cannot-freeze-a-seller.md)).
- A bridge secret belongs to one free buyer or one seller, never both.
- The automatic check of unpaid orders takes turns between accounts.

The console lists free models first and labels how each model is paid.

## Consequences

An installation that has `OPEN_SIGNUP` at `1` or `existing` together with
billing was closed to public accounts. It opens when it upgrades, so its
operator must set `OPEN_SIGNUP=0` first to keep it closed. With `invited`, web
invitees of such an installation gain the free models of the pool. Removing an
invitation still closes its workspace, so its balance must be settled first, as
ADR 0117 states.

Sales can open with USDC only. Card payments need their own switch and carry the
risk of disputes, which an account limit reduces but does not remove. One person
with several GitHub accounts has one limit for each.
