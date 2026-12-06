# ADR 0006: Keep the historical `gateway` names the buyer portal already wrote

- Status: Accepted
- Date: 2026-12-05
- Owners: Gyblos maintainers

## Context

The buyer portal was called the buyer gateway while it was unreleased. Renaming
the product surface (command, modules, docs) would also have renamed three kinds
of value that are not display names: private files and directories an existing
install already created, values exchanged with an already running helper
process, and the component field of persisted local diagnostics.

## Decision

Display names, subcommands, module paths, package exports and documentation use
`portal`. These values keep their historical `gateway` spelling:

- Private home names: the `buyer-gateway/` directory, `gateway.lock`,
  `gateway.json`, `buyer-gateway-service-pipe`, `buyer-gateway.env` and
  `buyer-gateway.log`.
- Helper-process wire values: `gateway-ready`, `gateway-stop`, `gateway-error`,
  `gateway-tunnel`, `gateway-tunnel-connector` and `gateway-tunnel-ready-state`
  (`PORTAL_SIDECAR` and `PORTAL_TUNNEL_SIDECAR` in
  `packages/protocol/src/buyer-api/constants.ts`).

OS-level registrations (the service unit, launch agent, scheduled task, pipe
prefix and the `GYBLOS_PORTAL_*` service environment) are named `portal` because
they are created at install time and the feature is unreleased, so no install
depends on the old spelling.

## Consequences

Every consumer reads the same files and pipes across the rename. The diagnostic
component is `buyer-portal`, so records written before the rename keep their
`buyer-gateway` component and simply miss the portal-specific metadata. Changing
any of these values later requires a migration that renames the existing private
paths and accepts both helper-process values for one release, not just an edit.

## References

- [Buyer portal](../buyer-portal.md)
- [Architecture](../architecture.md#local-data)
- [Diagnostics](../diagnostics.md)
