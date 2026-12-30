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
- [Gateway analytics plan](gateway-analytics-plan.md) tracks the internal SDK,
  inference metrics and business reporting with acceptance fixtures.

## Run a node

- [Run a gateway](gateway.md) with GitHub sign-in, optional open registration,
  shared free buyers, BYOK or private managed inference. See
  [native buyer capacity](gateway.md#configure-a-shared-buyer) and
  [request reconciliation](gateway.md#charge-a-request-and-reconcile-the-seller).
- [Verify open signup and free inference](gateway-free-acceptance.md) before
  inviting users to a deployment.
- [Run a seller over Iroh, HTTPS or both](transports.md) with the standard buyer
  and reusable channels.
- [Connect a managed HTTPS merchant](managed-merchant.md) to an operator-funded
  payment channel.
- [Running a node from a checkout](running-a-node.md): a seller or buyer from a
  checkout, the Docker seller, the install script and the packaged seller.
- [Configuration](configuration.md): the `config.toml` file, its validation and
  `gyblos doctor`.
- [Guided buyer setup](buyer-init.md): `pnpm buyer:init` and the buyer's
  `config.toml`.
- [Diagnostics](diagnostics.md): content-free operational logs and how to read
  them.
- [Request timing](request-timing.md): per-request phase timing of the buyer and
  the `--timing` output.

## Payments

- [Payments](payments.md): the payment paths and the x402 integration.
- [Cache compatibility](network-compatibility-cache.md) covers negotiation,
  metering, signed evidence and local validation.
- [Payment sessions](payment-sessions.md): reusable buyer-authorized payment
  sessions, seller capacity and buyer routing.
- [Concurrent channel acceptance](channel-acceptance.md) tracks the 26 required
  cases, executable evidence and remaining gaps.
- [Buyer channel view states](payment-sessions-states.md): the seven derived
  channel states, the transition table behind them and its checked diagram.
- [Recovery and reconciliation](recovery.md): what to do when a paid call fails
  halfway.
- [Buyer API keys](buyer-api-keys.md): delegated API keys with a spending limit,
  created in the desktop app.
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
- [Desktop signing](desktop-signing.md): the Apple account, certificate, secrets
  and variables that sign release packages.
- [Desktop wallet backup](desktop-backup.md): the encrypted wallet backup
  format.

## Contributing and standards

- [CONTRIBUTING](../CONTRIBUTING.md): how to contribute, including with AI
  tools.
- [AGENTS](../AGENTS.md): the repository rules.
- [Code standards](code-standards.md): detailed style behind the rules.
- [Tests](../tests/README.md): test layout, native skips and acceptance runs.
- [Buyer channel pool invariants](payment-pool-invariants.md): the `fast-check`
  command suite, its invariants and the `invariants:deep` sweep.
- [CI tiers](ci-tiers.md): what runs on a pull request, a push to `develop`, the
  nightly and a release.
- [CLI end-to-end coverage](cli-e2e-coverage.md): every `gyblos` command ships
  with a CLI end-to-end test or a reviewed exception.
- [Technology stack](stack.md): what the repository runs on and why.
- [Static analysis](static-analysis.md): the Semgrep workflow.
- [Third-party notices](third-party-notices.md): bundled third-party material
  and its terms.
- [Network compatibility plan](network-compatibility.md) covers the first
  supported release and verification across versions.
- [Protocol specification](../packages/protocol/SPEC.md): wire contracts,
  signing domains and golden vectors.

## Operations reference

- [Discovery index](discovery-index.md): the discovery index Worker, its
  endpoints, security model and storage.
- [Metrics collector](metrics-collector.md): the metrics collector Worker that
  receives receipts and observations and serves public stats.
- [Seller probe](seller-probe.md): the Gyblos-run free-offer probe, its home,
  private question, runs and identity rotation.
- [Buyer authentication](buyer-auth.md) covers the GitHub session issuer,
  credentials and operator setup.
- [Welcome credit](free-credits.md) covers explicit claims through buyer
  sign-in, grant tokens, reservations and reports, its variables and operator
  setup.
- [Public service alerts](public-service-alerts.md): uptime monitors, Worker
  problem-code alerts and their first checks.
- [Growth report](growth-report.md): the private weekly growth and retention
  command, its private inputs and its definitions.
- [Repository maintenance](repository-maintenance.md): maintainer
  responsibilities for the public repository.
- [AI security review](../tooling/security-review/README.md): the automated
  security review tooling.

## Design notes

- [Model verifier](model-verifier.md): design and measurements for checking that
  a seller serves the model it declares.

## Lab

- [lab/README.md](../lab/README.md): lab devnet checks, the local facilitator,
  synthetic acceptance runs and published evidence.
- [Service and client compatibility](network-compatibility-services.md) covers
  client formats, credit recovery and receipt accounting.
- [Concurrency load](lab-concurrency.md): the `lab:concurrency` driver, which
  runs simultaneous buyers against a real seller process and a real engine.
- [Scenario transcripts](lab-scenario.md): the `lab:scenario` driver, its five
  payment-session transcripts and `lab:screenshots` for the desktop preview.
