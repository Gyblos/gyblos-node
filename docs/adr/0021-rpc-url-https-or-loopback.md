# ADR 0021: An RPC URL is https, or plain http only on a loopback host

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

The buyer's configured RPC endpoint is the trust root for the failed-deposit
proof and the blockhash-expiry absence path (ADR 0011). A role stores that URL
as `rpcUrl` in `role.json`; the node also reads it from `GYBLOS_RPC_URL`, from
`node.rpc_url` in config.toml and from `--rpc-url`. Plain `http:` to a remote
host lets any party on the network path answer the RPC, so a remote plain-http
endpoint could report a landed deposit as absent.

Role creation, `gyblos seller rpc set`, buyer init, and the node config flag and
file already refused a remote plain-http URL. The role-file reader, the role
setter and the `GYBLOS_RPC_URL` environment reader still accepted one.

## Decision

An RPC URL must be `https`. Plain `http` is accepted only for `localhost`,
`127.0.0.1` or `[::1]`. Every reader of a role RPC applies that rule. The error
a reader or the installer raises names the refused setting (`rpcUrl` in
`role.json`, `GYBLOS_RPC_URL`) without echoing the value; some commands print
their own message instead, as `gyblos seller rpc set` does. The environment
reader reports `INSECURE_URL` for a remote plain-http value, as the flag and the
file already do.

## Consequences

- A role file that holds a remote plain-http RPC no longer loads. Homes created
  by beta.13 or earlier can hold one, because `setupRole` did not check
  `GYBLOS_RPC_URL` before beta.14. `gyblos seller rpc set` cannot repair a role
  it cannot load, so its operator sets `rpcUrl` to an `https` endpoint by
  editing `role.json`.
- Local development on loopback is unchanged.
- The environment reader still accepts a keyed `https` URL whose query names a
  key; only the scheme rule applies there. The flag and the file keep their
  stricter query policy.
- The rule does not make an `https` endpoint honest. ADR 0011's residual risk
  for an endpoint that answers falsely stands.
