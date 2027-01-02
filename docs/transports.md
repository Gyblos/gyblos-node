# Operate a seller over Iroh, HTTPS or both

The seller owns one identity, one offer set and one financial state. Iroh and
HTTPS carry the same Gyblos protocol. An application keeps using its buyer's
local API or the configured gateway. Neither a public model URL nor a provider
API key implements the Gyblos peer protocol.

Use the [seller guide](../apps/docs/content/docs/sellers/transports.mdx) for
installation and the
[buyer guide](../apps/docs/content/docs/buyers/command-line.mdx#transport) for a
free, pinned connection check. These instructions describe builds with the
transport options. Check the exact package and discovery service before enabling
a new route. A source change alone establishes no release or deployment.

## Select one seller mode

Keep `[transport]` in the seller's existing `config.toml`. On a fresh native
installation, `gyblos seller init --transport` also accepts the modes below.
Omitting the mode preserves Iroh. Before starting, run
`gyblos config validate --config PATH`. It reports `transportMode` and
`maxConcurrentRequests` when set explicitly, including in the JSON data. These
describe the file. Use `gyblos seller status` for live listeners. For HTTPS add
`--https-origin` and optionally `--https-bind`. These flags write settings.
Provision the certificate separately.

| Mode    | Listener and network                                                    | Discovery when enabled                                                           |
| ------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `iroh`  | Existing direct and relay paths, no public web listener                 | Legacy Iroh listing                                                              |
| `https` | HTTP/2 over TLS 1.3 on public TCP 443, no Iroh relay or UDP requirement | HTTPS-capable clients only                                                       |
| `both`  | Both listeners in the same seller process                               | One identity in the combined view, still discoverable over Iroh by older clients |

Merge the following sections with existing settings. Never start a second seller
against the same role directory.

```toml
[transport]
mode = "both"
https_origin = "https://infer.example.com"
https_bind = "127.0.0.1:8443"

[limits]
max_concurrent_requests = 1
```

The explicit limit applies to all engines, offers and routes together. Two
buyers reaching different listeners compete for the same slot. Raising the limit
requires matching engine capacity. It does not change the number of open payment
sessions or allow two outstanding executions on one sequential channel. Free,
welcome and paid requests share the node's execution capacity. Both routes also
share the per-model limits. Concurrent paid requests on one channel require a
separately negotiated `session_window` when opening the channel. See
[seller limits](configuration.md#seller-limits).

For a single model, put `max_concurrent_requests = 2` on its `[[offers]]` entry
and `session_window = 2` under `[limits]`. With no explicit node limit, the
seller derives capacity from the offers. A global
`[limits].max_concurrent_requests = 1` still caps the node at one generation.
Opening a channel admits one buyer operation first. After the first verified
dispatch the router rechecks queued requests against the actual window, each
offer's capacity and the remaining budget. A free model selected on the same
seller cannot use a paid window. When the buyer waits, refresh its quote after
the active calls release the seller. Other eligible paid calls can proceed. The
wait policy keeps its original deadline. Cancelling the free request leaves the
paid operations intact. By default, a zero-price quote cannot turn into a charge
on refresh. A second listener adds reachability without adding slots. A failed
listener is withdrawn and closed independently while the other can continue
serving.

## Terminate TLS at the node

1. Replace the example origin with a public lowercase DNS hostname you control.
   Omit credentials, explicit ports, paths, a trailing slash, queries and
   fragments. Confirm that the host can be disclosed before opting into
   publication.
2. Put the server certificate first and its intermediates after it in
   `$GYBLOS_HOME/seller/tls-cert.pem` (up to 128 KiB). Put its matching
   unencrypted PEM key in `$GYBLOS_HOME/seller/tls-key.pem` (up to 16 KiB). Both
   must be regular, single-link files owned by the seller account. Use directory
   mode `0700` and file mode `0600` on Unix. Install renewed files under the
   same names, run `gyblos doctor` and restart the seller. Keep TLS material
   separate from node, owner, payment and engine keys.
3. Route public TCP 443 to the node. For example, use a same-host layer 4 proxy
   with TCP pass-through to the default listener `127.0.0.1:8443`. A direct
   listener on port 443 also works when the service account can bind it. Keep
   the process unprivileged. For containers, place the forwarder in the same
   network namespace or bind a reachable container address and publish only the
   Gyblos port to the forwarder. The standard installer Compose file exposes no
   such port.
4. Preserve TLS end to end, including HTTP/2 negotiation. Both peers bind their
   node identities to this connection using the TLS exporter. An HTTP reverse
   proxy or CDN that decrypts traffic breaks the binding even if it uses TLS
   upstream. A browser, a GET health check or a successful TLS handshake does
   not demonstrate a working authenticated Gyblos stream.

Keep vLLM on its private OpenAI-compatible base URL, typically
`http://127.0.0.1:8000/v1`. Keep Ollama on its existing private port (typically
11435 for a dedicated instance or 11434 for the app). In Compose, use the
private service address. Configure these as the engine, never the public origin
or TCP forwarding target. Other supported engines work behind the same listener.

## Buyer routing and discovery

The buyer defaults to `GYBLOS_BUYER_TRANSPORT=auto`. Explicit `iroh` and `https`
filter the routes before connecting. `GYBLOS_BUYER_RELAY_ONLY=1` restricts
automatic routing to Iroh relays and conflicts with explicit HTTPS. Clear
`GYBLOS_IROH_BIND` and `GYBLOS_IROH_EXTERNAL_ADDR` when requiring HTTPS. These
choices do not alter price or seller trust.

The buyer verifies the signed presence and its associated origin proof. The
[discovery index](discovery-index.md) defaults to an Iroh-compatible view. On
compatible indexes, the sellers and models queries accept `transport=https` for
HTTPS-capable entries and `transport=auto` for all eligible routes. The combined
view counts a dual seller once. Publication is opt-in. Publication off does not
disable peer access for configured buyers. A degraded dual seller advertises
only the active route. During startup the seller waits up to 30 seconds for Iroh
to complete the home relay handshake after binding. The native watcher reports
URLs even during a failed handshake. Before serving, the adapter also requires
the native count of established relay connections to exceed the count of closed
connections. It releases the watcher on success and on timeout. In `both` mode a
working HTTPS listener can then serve on its own. An Iroh-only seller reports
the startup failure.

If a listener stops accepting connections, the process queues a new presence for
the remaining route and refreshes local status. Loss of the final listener marks
the seller failed and requests a withdrawal. Publication quotas, outages and
cache lifetimes can delay these changes. A running listener does not prove DNS,
external routing or relay reachability. Fix the cause, drain active work and
restart to restore a lost route. Inspect
`gyblos logs --component seller-transport` for static failure codes.

The origin can identify the host, including its public IP through DNS. Keep the
local bind address, engine URL and TLS private key private.

For a configured buyer, add fields to the existing `[[sellers]]` entry
containing the independently verified owner and NodeId. Keep its trust policy. A
manual pin alone does not grant an HTTPS origin.

```toml
https_origin = "https://infer.example.com"
iroh_available = true
```

For HTTPS only, omit `iroh_available`, `relay_url` and any direct addresses. A
relay URL or nonempty `direct_addresses` alongside the origin already selects
both routes. Use `iroh_available = true` to allow default Iroh settings without
either address hint. Omit the marker for legacy Iroh pins.

Automatic routing reuses a verified connection. It starts with Iroh for a new
dual seller and can remember a successful HTTPS route in a bounded in-memory
cache for that NodeId and origin. The buyer can try the other eligible route to
the same seller only if the connection fails before any application data is
sent. A busy seller stays busy across listeners. Identity failures or uncertain
execution or payment outcomes never authorize replay on another route. Preserve
the journal and follow [recovery](recovery.md). An uncertain payment keeps the
deposit committed and blocks that seller until resolved.

The gateway's separately negotiated [merchant connector](managed-merchant.md)
has its own HTTP API, authorization and batch journal. It cannot serve as the
public origin of this peer transport.

## Roll out one route at a time

- Establish an Iroh baseline with the exact distributable, one free offer and
  one shared slot. Verify the advertised model ID, a streamed response and
  cancellation. Keep the original route working while testing changes. Compare
  [local timing](request-timing.md) for fresh and reused connections separately.
  Public route counts group HTTPS with unknown paths.
- Confirm `gyblos --help` lists the transport flags. Check the seller's active
  home and service environment. Run `gyblos doctor` before starting and
  `gyblos seller status` afterward. Use `--online` on status only when checking
  an intended public listing. A local preflight does not verify DNS, the public
  certificate chain or remote reachability.
- Before announcing support, check each enabled route separately from a
  compatible external buyer with a zero spending limit. Pin the seller and use
  the same model. Test the actual gateway buyer as well. Cover vLLM and Ollama
  separately. In dual mode verify that two simultaneous requests contend for the
  same slot. Inspect only content-free [diagnostics](diagnostics.md). Keep
  addresses and credentials private.
- Exercise channel opening, reuse, acknowledgements, failures and closure with
  synthetic funds in an isolated lab. Require no duplicate generation or
  approval after an interruption. A loopback result cannot establish WAN
  performance, GPU capacity or a real settlement.
- Before withdrawing a route, stop admitting new work on the affected seller,
  let active work drain and reconcile pending channels. Preserve the home and
  the last reachable path until reconciliation succeeds. To return to Iroh,
  remove the HTTPS fields, set `mode = "iroh"`, restart and check the listing.
  Verify all clients that depended on HTTPS can use Iroh.
