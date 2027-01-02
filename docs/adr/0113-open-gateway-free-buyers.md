# ADR 0113: Open GitHub registration with wallet-free buyer slots

- Status: Accepted
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

[Dedicated buyers](0098-hosted-gateway.md) bind a GitHub session and welcome
credit to one node. Adding a home, bridge secret and service per user makes
self-service registration impractical.
[Managed inference](0099-managed-gateway-credit-and-shared-channels.md) has its
own credit ledger and settlement obligations. A free service needs neither a
deposit nor access to another person's grant.

## Decision

Allow GitHub web registration when an operator explicitly enables an isolated
pool of wallet-free buyers and leaves billing disabled. A private pool can serve
only invited web accounts. Keep admission separate from buyer capacity. The
installer preserves the original public behavior when a pool is specified
without an access mode. Private operators select `sharedAccess: "invited"`.
Device invitations retain their own buyer and login in either mode.

Better Auth verifies the GitHub callback and issues each user their own session
and revocable keys. The numeric GitHub ID selects a workspace. D1 accounts for
admission and usage by owner, including the Playground. An invitation takes
precedence over open registration. Give public users a distinct account name and
workspace header so a change of access mode cannot silently authorize a stale
tab or promote its keys. The configured mode is checked again on each
authenticated request.

Only the operator signs in locally to each buyer node. A private owner marker
binds the volume to the slot and operator. The bridge accepts model list and
chat commands. The Worker selects among slots configured for a bare model ID.
Each Durable Object admits one inference and one independent catalog query, and
the native receiver enforces the same limits. A busy or unreachable slot may be
replaced before the bridge sends a request. Any failure after dispatch ends that
attempt, including an ambiguous delivery. Disconnecting a caller cancels its own
request ID.

The native buyer verifies the seller, model, variant, quantization and zero
prices at discovery and checks the winning quote including its maximum charge. A
shared buyer cannot claim a welcome grant. BYOK requires an explicitly selected
provider and permission. No request falls back to a provider, a grant or a
funded buyer.

## Consequences

Capacity depends on the available buyer processes, the seller's concurrency and
its free-token budgets. A seller sees the operator's node as its buyer. Users
can share that node's seller-side allowance while retaining independent Gateway
quotas. A public listing may disappear as seller availability changes. The
system can return backpressure without replaying a prompt or charging another
account.

This changes invitation-only onboarding for the free route. The personal device
flow and private managed payments retain their existing rules. The public route
needs no new database migration, payment protocol or public seller metadata.
Follow the [operator guide](../gateway.md#open-registration) and
[acceptance checks](../gateway-free-acceptance.md).
