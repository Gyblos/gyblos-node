# Repository documentation

These pages describe how Gyblos Node works and how to build, run and change it.
To run a seller or use the desktop app, start with the public guides at
[docs.gyblos.com](https://docs.gyblos.com), in English and Spanish; their source
is [apps/docs](../apps/docs/README.md).

## Start here

- [README](../README.md): what Gyblos is, where to start and how to develop
  locally.
- [Known limitations](limitations.md): what Gyblos doesn't do or hasn't proven.
- [Public decisions](public-decisions.md): decided and proposed product and
  engineering directions.
- [Architecture](architecture.md): packages, apps and the dependency rule.
- [Target architecture](target-architecture.md): the decided shape for symmetric
  seller and buyer roles, one local control contract and agent access.

## Run a node

- [Running a node from a checkout](running-a-node.md): a seller or buyer from a
  checkout, the Docker seller, the install script and the packaged seller.
- [Configuration](configuration.md): the `config.toml` file, its validation and
  `gyblos doctor`.
- [Direct HTTPS with Caddy](buyer-portal-caddy.md): streaming and VPS hardening
  for buyer portals.
- [Guided buyer setup](buyer-init.md): `pnpm buyer:init` and the buyer's
  `config.toml`.
- [Diagnostics](diagnostics.md): content-free operational logs and how to read
  them.

## Payments

- [Payments](payments.md): the payment paths and the x402 integration.
- [Payment sessions](payment-sessions.md): reusable buyer-authorized payment
  sessions, seller capacity and buyer routing.
- [Recovery and reconciliation](recovery.md): what to do when a paid call fails
  halfway.
- [Buyer API keys](buyer-api-keys.md): delegated API keys with a spending limit,
  created in the desktop app.
- [Buyer portal](buyer-portal.md): the design for sharing a buyer through a
  public edge, its threat model, abuse controls and data policy.
- [Sharing a buyer with trusted people](buyer-sharing-interim.md): the interim
  private-network procedure, with one delegated key per person.
- [Promo codes](promo-codes.md): minting, distributing and operating
  seller-issued codes for the pilot.

## Discovery and identity

- [Discovery](discovery.md): the discovery client, trust rules and the index
  wire contract.
- [Identity](identity.md): node identity in the 8004 agent registry.

## Receipts and telemetry

- [Receipts](receipts.md): signed receipts, the local receipt receiver and its
  policy.
- [Telemetry](telemetry.md): local content-free telemetry events and the
  optional OpenTelemetry adapter.

## Desktop app

- [Desktop app](desktop.md): building, running and packaging the Electron app.
- [Desktop signing](desktop-signing.md): the Apple and Microsoft accounts,
  certificates, secrets and variables that sign release packages.
- [Desktop wallet backup](desktop-backup.md): the encrypted wallet backup
  format.

## Contributing and standards

- [CONTRIBUTING](../CONTRIBUTING.md): how to contribute, including with AI
  tools.
- [AGENTS](../AGENTS.md): the repository rules.
- [Code standards](code-standards.md): detailed style behind the rules.
- [Tests](../tests/README.md): test layout, native skips and acceptance runs.
- [Technology stack](stack.md): what the repository runs on and why.
- [Static analysis](static-analysis.md): the Semgrep workflow.
- [Third-party notices](third-party-notices.md): bundled third-party material
  and its terms.
- [Protocol specification](../packages/protocol/SPEC.md): wire contracts,
  signing domains and golden vectors.

## Operations reference

- [Discovery index](discovery-index.md): the discovery index Worker, its
  endpoints, security model and storage.
- [Metrics collector](metrics-collector.md): the metrics collector Worker that
  receives receipts and observations and serves public stats.
- [Public service alerts](public-service-alerts.md): uptime monitors, Worker
  problem-code alerts and their first checks.
- [Repository maintenance](repository-maintenance.md): maintainer
  responsibilities for the public repository.
- [AI security review](../tooling/security-review/README.md): the automated
  security review tooling.

## Design notes

- [Model verifier](model-verifier.md): design and measurements for checking that
  a seller serves the model it declares.
- [Tunnel providers for the buyer portal](buyer-portal-tunnels.md): ngrok
  licensing, streaming through tunnels, and the options for a public address.
- [Buyer sharing capacity](buyer-sharing-capacity.md): how much sharing one
  buyer can carry, the invariants scaling must keep, and proposed buyer changes.
- [Buyer key evolution](buyer-key-evolution.md): a least-privilege provisioning
  credential, expiry, self-service reads, budget periods and rotation.
- [Custody models for shared buyers](buyer-sharing-custody.md): who pays when a
  buyer is shared, and why Gyblos stays non-custodial.
- [Buyer portal administration](buyer-portal-admin.md): where administration
  lives per deployment, content-free abuse evidence and one-time setup links.

## Lab

- [lab/README.md](../lab/README.md): lab devnet checks, the local facilitator,
  synthetic acceptance runs and published evidence.

The [named tunnel runbook](buyer-tunnel.md) covers operator setup, health and
shutdown. The
[desktop tunnel validation runbook](buyer-portal-tunnel-validation.md) covers
the authorized real-tunnel acceptance procedure.
