# ADR 0080: One seller identity with Iroh and HTTPS listeners

- Status: Accepted
- Date: 2026-12-27
- Owners: Gyblos maintainers

## Context

An operator with a private inference server and a public TLS endpoint needs a
way to sell without running Iroh. Existing sellers use direct and relayed Iroh
connections. Starting a second seller to serve HTTPS would split capacity,
quotes, receipts and payment recovery while advertising the same resources
twice. The hosted gateway and self-managed buyers need to reach the same seller
independently.

## Decision

One node loads its existing identity before binding listeners. A seller chooses
`iroh` (the default), `https` or `both`. HTTPS-only operation can run without a
native Iroh module. Iroh authenticates its own connections. HTTPS authenticates
both NodeIds on a TLS 1.3 connection using HTTP/2 and the signed exporter
binding specified in the
[protocol](../../packages/protocol/SPEC.md#https-peer-connections). TLS must
reach the node. The private engine remains behind the seller.

A seller explicitly opts into publishing a public origin. A separate signed
proof names the origin, whether Iroh is also available, and the signature of the
current presence. This binds it to a catalog, NodeId, sequence and expiry
without changing any v2 signed bytes. The index stores the proof and its
presence sequence together. The legacy view contains only Iroh-capable sellers.
The combined view returns each seller once. A seller refreshes its presence when
a listener ends and requests withdrawal on loss of the last listener.

Buyers verify the listing, identity and offer as before. The automatic policy
uses Iroh first for a new dual-route peer, can reuse a successful verified route
and tries another advertised route only after a connection failure before
dispatch. A relay-only policy stays on Iroh. Authentication failures and busy
responses do not authorize a second attempt. For compatibility, an index that
explicitly rejects the automatic query as unknown can be queried once with the
legacy selector within the same deadline. An explicitly HTTPS-only buyer never
uses that fallback.

A direct control exchange can renew presence before the index updates. The buyer
keeps the v2 replay file intact. In a separate bounded private cache it pairs
the digest of the newer direct presence with the index sequence and digests of
the verified listing and route. An intermediate signed renewal can advance that
sequence only for the same owner, node, origin and Iroh capability. The listing
must match the buyer's latest verified catalog digest, including when a direct
exchange refreshed that catalog first. Earlier listings then stop matching,
including after restart. The buyer still checks the live signed listing,
ownership and current offer. A new indexed observation at the direct sequence
removes the link. Missing evidence cannot authorize an older listing. The cache
holds neither addresses nor signed records. An already answered Iroh peer with a
usable channel can still be asked for fresh prices during a short listing gap.

The listeners share admission, execution, cancellation, payment sessions and
receipts. A connection is not a unit of seller capacity. A second connection
does not increase the configured concurrency limit or allow simultaneous
authorizations on a sequential channel. The gateway is another buyer. The owner
of a self-managed buyer can select the seller without using the gateway. For
uncertain paid results the same journal, channel and
[per-seller recovery rule](0050-payment-in-doubt-blocks-one-seller.md) apply.

## Consequences

Operators who choose HTTPS need a certificate, public DNS and end-to-end TLS.
They can use a TCP forwarder. Publishing exposes an origin and may reveal the
host IP. A dual seller can continue serving on a surviving listener. The status
file reflects local listeners. Index caches, failed publications and public
reachability can differ from that local state. Restoring an ended listener
requires a restart. See [the operator guide](../transports.md).

The discovery migration and compatible index must be in place before HTTPS
publication. Legacy buyers can continue to use Iroh during rollout. The
OpenAI-compatible and Ollama engine adapters keep their private interfaces. This
change neither adds a payment method nor requires a gateway account to establish
a peer connection. Existing buyer access policies still apply.
