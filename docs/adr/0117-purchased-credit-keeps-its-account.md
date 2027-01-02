# ADR 0117: Purchased credit keeps its account

- Status: Accepted
- Date: 2027-01-02
- Owners: Gyblos maintainers

## Context

[Open registration](0113-open-gateway-free-buyers.md) ties a public account to
the health of the free buyer pool and to the signup switch. A pool error, a
closed signup or a later invitation makes the account unreachable. That is
acceptable for free access. It is not for an account that holds
[prepaid credit](0099-managed-gateway-credit-and-shared-channels.md). Turning
credits off to stop sales also stops spending and the crediting of payments in
transit.

## Decision

Separate who may enter from what the pool can serve. An existing public account
keeps access while `OPEN_SIGNUP` is `1` or `existing`, whatever the state of the
pool. Only `1` with a usable pool accepts a new account. `0` and `invited` still
close every public account.

An account with a credit order stays on its public workspace when its owner is
invited. Every other invitation keeps the isolation rule of ADR 0113. Keys,
orders and ledger entries never move between workspaces.

`TOPUPS_ENABLED` controls new orders only. Existing orders, spending, webhooks
and recovery follow `CREDITS_ENABLED` and the settings of each payment method.

Public access stays closed while billing is enabled. Combining them is a
separate decision.

## Consequences

An operator can stop growth or sales without holding customer funds. An unpaid
order also keeps the public workspace, because its payment may still arrive.
Removing a web invitation still closes that workspace and any credit in it, so
an operator must settle the balance first. If that person later orders credit in
a public account, a new invitation opens the public one. Existing installations
that sell credit must set `TOPUPS_ENABLED=1` when they upgrade.
