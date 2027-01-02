# ADR 0115: Share overlapping catalog reads on one connected buyer

- Status: Proposed
- Date: 2026-12-31
- Owners: Gyblos maintainers

## Context

A [shared buyer](0113-open-gateway-free-buyers.md) serves one catalog query
independently of chat admission. Concurrent sign-ins, model lists and welcome
previews can otherwise compete for that one query. A user may see an empty
catalog or an unavailable campaign while the seller is ready.

## Decision

Let the buyer's Durable Object issue one empty model-list request for
overlapping readers of the same authenticated connection. The internal read
accepts no user payload. Verify the buyer binding, shared role and connection
generation before joining. Keep only the bounded catalog bytes in memory until
completion. Return a separate response to each reader. The Worker still applies
each caller's model allowlist, workspace, key permissions and grant status
independently.

A reader can leave without cancelling the other readers. Cancel the upstream
query when its last reader leaves or its control deadline expires. Discard any
pending result on replacement or disconnection. Never reuse a completed result.
Keep independent admission and cancellation for chats. A promotion may share the
catalog lookup used to check supply. Each claim and balance query runs
separately. Dedicated accounts, managed calls and provider requests cannot join
a read.

## Consequences

The connector protocol and seller capacity stay unchanged. The internal read is
bounded to 256 waiting callers, 8 KiB of UTF-8 and the 30-second control
deadline. An overloaded or disconnected buyer contributes no catalog until a new
query succeeds. This limit only covers metadata. The
[connection tests](../../tests/gateway-catalog-read.test.ts) and
[workerd campaign exercise](../../tests/lab/gateway-credits-local.ts) cover
independent cancellation, invalidation, separate accounts and usage.
