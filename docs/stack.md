# Gyblos Node technology stack

What this repository runs on, why each piece was chosen, and when to use Rust
instead of TypeScript. Exact versions are pinned in each `package.json`; the
versions below are the ones to expect when you read the code. Decisions behind
these choices are summarized in [public-decisions.md](public-decisions.md).

## At a glance

| Layer          | Technology                                                                                              | Version                            | Why                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Language       | TypeScript (strict), Node.js                                                                            | TS 6.0.3, Node 24.22.1             | One language across payments, buyer, seller and lab; the x402 and Solana SDKs are TypeScript |
| Workspace      | pnpm workspaces                                                                                         | pnpm 10                            | A simple monorepo with no build orchestrator                                                 |
| Payments       | x402 reusable channels                                                                                  | batch-settlement                   | Deposit once per seller and approve cumulative usage.                                        |
| Chain          | Solana devnet and mainnet (`@solana/kit`, `@solana-program/token`), LiteSVM for offline program tests   | kit 8.7.0, litesvm 1.6.4           | Fast, cheap settlement; payment channels from the x402 SVM scheme                            |
| P2P transport  | Iroh (`@number0/iroh`)                                                                                  | 1.2.0                              | Connect to a public key behind home NAT, QUIC, end-to-end encryption, relay fallback         |
| HTTP           | Express (loopback x402 HTTP seller, lab facilitator), Node `http` (buyer endpoint)                      | express 4.22.3                     | Loopback-only servers with Host validation                                                   |
| Inference      | Ollama, OpenAI-compatible servers and the Anthropic API as `Engine` adapters; `@huggingface/tokenizers` | tokenizers 0.2.0                   | The seller picks its engine; the buyer recounts tokens with a public tokenizer               |
| Workers        | Hono on Cloudflare Workers with D1 and Drizzle (`apps/discovery-index`, `apps/metrics-collector`)       | hono 4.13.23, drizzle-orm 0.45.4   | Small public services with SQL storage and no servers to run                                 |
| Desktop app    | Electron, React, Vite                                                                                   | electron 45.8.2, react 19.3.1      | One cross-platform app that bundles the local buyer                                          |
| Web            | Next.js with Fumadocs (`apps/docs`), Next.js (`apps/explorer`), Tailwind CSS                            | next 16.5.3, fumadocs-core 16.20.2 | A static bilingual docs site and a server-rendered explorer                                  |
| Telemetry      | OpenTelemetry metrics SDK (`packages/telemetry-otel`)                                                   | sdk-metrics 2.12.1                 | An optional exporter for content-free aggregate metrics                                      |
| Quality        | ESLint, Prettier, Node test runner with `tsx`, dependency-cruiser                                       | eslint 10.17.0, prettier 3.10.3    | Typecheck, lint, boundaries and offline tests on every change                                |
| Security scans | Semgrep CE, Gitleaks ([static-analysis.md](static-analysis.md))                                         | semgrep 1.183.0                    | Repository-specific rules and secret scanning on every pull request                          |

## Why Iroh

Iroh identifies every device by an Ed25519 key and dials that key, not an IP.
Peers first meet through a relay, then try a direct UDP path (hole punching).
When a direct path is not possible, traffic stays on the relay, which cannot
read it. That lets a seller on a home connection sell without opening ports,
which is central to Gyblos. The alternatives considered were libp2p (heavier,
and public relays cut long streams), a Mainline DHT with IP and port (excludes
home sellers), Hyperswarm and outbound tunnels.

The relay is a meeting point and a fallback, not a mandatory hop. Peers use it
to exchange addresses and coordinate hole punching; once a direct path works,
data flows peer to peer. Traffic stays on the relay only when a direct path
fails (strict NAT, CGNAT, some mobile networks). Relays are stateless and
replaceable.

The Iroh library is free and open source (MIT or Apache-2.0). Gyblos runs its
own `iroh-relay` servers at `na1.relay.gyblos.com` and `na2.relay.gyblos.tech`,
open to every client and bounded by per-client rate limits. The public n0 relays
are not used. See [running-a-node.md](running-a-node.md#relays).

Limits that matter here:

- A direct connection reveals each peer's IP to the other. Relay-only mode hides
  it from the other peer, not from the relay.
- One relay (`na1`) is configured by default.
- The JavaScript binding is narrower than the Rust crate: it exposes no DHT,
  pkarr or gossip API and has no Intel Mac build.

Iroh docs: [what is iroh](https://docs.iroh.computer/what-is-iroh) ·
[NAT traversal](https://docs.iroh.computer/concepts/nat-traversal) ·
[relays](https://docs.iroh.computer/concepts/relays) ·
[address lookup](https://docs.iroh.computer/concepts/address-lookup) ·
[security and privacy](https://docs.iroh.computer/concepts/security-privacy)

## Cloudflare Workers and Wrangler

Wrangler is a root `devDependency` pinned to one exact version; every package
that declares it uses the same one (`tooling/wrangler-version.test.ts`), and the
discovery index operator scripts run that version through npx. Use the installed
one with `pnpm exec wrangler` from a Worker's directory, for example
`pnpm exec wrangler deploy` (deploys need founder approval; the explorer runs
`pnpm build:cloudflare` first). `pnpm workers:check` runs
`wrangler deploy --dry-run` for the metrics collector (its default and its
`mainnet` environment) and the discovery index, without Cloudflare credentials
or API calls (Wrangler may still check npm for an update), and the CI `static`
job runs it on code changes. `pnpm check` runs it too. Uptime and problem-code
alerting for the public Workers is in
[public-service-alerts.md](public-service-alerts.md).

### Publishing the explorer

A new version takes a few seconds to reach every Cloudflare location. Meanwhile
a page of one version can ask for a file that only the other version has
([version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)),
and a page without its stylesheet shows unstyled. A missing file reaches the
Worker, so `apps/explorer/styles.ts` answers a missing stylesheet with the
version's own one, which is nearly the same, and tells the browser not to store
it. A missing script still answers 404: the page either stays as drawn and does
not respond, or Next.js replaces it with "This page couldn't load". A reload
once the new version is everywhere fixes both.

### Mainnet in the explorer

The explorer shows mainnet only when its Worker var `EXPLORER_MAINNET` is `on`;
`apps/explorer/wrangler.jsonc` commits it as `"on"`, so mainnet is the default
network and a plain `pnpm build:cloudflare && pnpm exec wrangler deploy` from
`apps/explorer` keeps it open. To close mainnet, with founder approval, set the
var to `"off"` and deploy again; a one-off
`pnpm exec wrangler deploy --var EXPLORER_MAINNET:off` closes it for that deploy
only, and the next plain deploy opens it again. After mainnet reopens, the first
mainnet snapshot appears within one scheduled run (2 minutes).

With mainnet on, each scheduled invocation refreshes devnet, then mainnet, one
after the other: up to twice `DISCOVERY.maxRequestsPerRun` (90 subrequests) and
two KV writes per invocation, 1,440 writes a day. That is above the Workers Free
plan's 50 subrequests per invocation and 1,000 KV writes a day; the Gyblos
Cloudflare account is on Workers Paid. Each run stops starting requests after
`DISCOVERY.runDeadlineMs` (20 seconds) and ends within about 28 seconds, so both
runs finish well before the next one.

`GYBLOS_DISCOVERY_URL` and `GYBLOS_COLLECTOR_URL` replace the explorer's sources
for both networks. They are for development and the page tests only: never set
them on the deployed Worker, where mainnet pages would read the overridden host.

## When to use Rust

TypeScript is the default. Most latency is network round-trips and model
inference, not CPU, so rewriting for speed alone rarely pays off. Use Rust for a
component when at least one of these holds:

1. **The feature only exists natively.** Iroh's Mainline DHT address lookup and
   `iroh-gossip` are Rust crates without TypeScript bindings; seller discovery
   over a DHT is the first candidate.
2. **It runs continuously on user devices.** A node daemon on laptops or phones
   benefits from a small binary, low memory and battery use, and direct
   embedding through Iroh's Swift and Kotlin bindings.
3. **A measured hotspot.** A profiler shows a CPU-bound path (for example
   signature verification or token counting at scale) where Rust gives a clear
   multiple, not a guess.

A Gyblos Rust component runs as a separate sidecar process using JSON-RPC over
stdio or a Unix socket. TypeScript re-verifies the signed envelopes it returns;
the sidecar receives neither keys nor payment headers, and payments stay in
TypeScript. This rule does not replace third-party native bindings such as the
Iroh SDK.

## Identity and limits

The 8004 identity adapter is described in [identity.md](identity.md). What
Gyblos does not do or has not proven, including decentralized discovery, is in
[limitations.md](limitations.md).
