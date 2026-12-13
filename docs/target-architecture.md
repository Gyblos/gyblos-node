# Target architecture

**Status: Decided.** The choices made are listed under [Decisions](#decisions).
This page specifies where the repository is going, not what it does today.
[architecture.md](architecture.md) describes the current code. Nothing here is
implemented until the code and that page say so.

**Conformance note (2026-12-11).** A read-only audit compared this page with
`develop`. What holds, and the check that proves it: the dependency direction
and layer boundaries (`pnpm boundaries`), import inertness
(`tests/entrypoint-inertness.test.ts`), diagnostics privacy (the canary tests),
and steps 1, 2, 4 and 5. What is partial: role symmetry, the shared node kit and
the local operator API. What the code contradicts today, now stated plainly
here: `--json` covers the seller and global commands plus five buyer and log
commands, `packages/node` holds both roles' policy, `apps/node` is not a thin
CLI, the desktop keeps its own budget and skips the buyer package, the operator
token is a buyer-home file, and no `Router` port exists. Invariants 1 and 2 and
part of 6 have a check. What remains a step, written below as plan: steps 3, 6,
7, 8 and 9.

The goal is one product that serves people and software agents equally: a person
in the desktop app, an operator in a terminal and an agent with no window all
use the same operations, on either role.

## Goals

- **Symmetric roles.** The seller and the buyer are each a library with a thin
  executable around it, reaching protocol, core and the adapters the same way.
  The buyer has that shape today; the seller still keeps its operator surface in
  `apps/node` and its policy in `packages/node`, which step 6 moves.
- **One operation, many surfaces.** Every command is a function with validated
  input and a typed result. The CLI, the local API and any agent tool only call
  it and present the result.
- **Agents are first-class.** Everything a person can do through a window, an
  agent can do without one, with machine-readable output.
- **One contract for local control.** The desktop app and a headless agent use
  the same authenticated local API. The app holds no logic of its own that an
  agent would have to reimplement.
- **Durable state has one owner.** Financial state lives in the role's process
  and its home, never in a second copy inside a user interface.

## Non-goals

- No change to protocol, core, inference or the adapters, with three stated
  exceptions: v1 signed offers, which no product path uses, are removed from
  protocol (step 4); the local operator API is defined in protocol (step 7); and
  the router leaves core for its own package behind a `Router` port in protocol
  (step 9). Every other boundary stays as [architecture.md](architecture.md)
  describes it.
- No new payment path. Paid inference uses USDC payment channels on Solana
  through the x402 `batch-settlement` scheme
  ([payment-sessions.md](payment-sessions.md)).
- No wire change. Signed contracts, signing domains, golden vectors, journals
  and private paths are preserved by every structural step.
- No hosted gateway design. [Routing and gateways](#routing-and-gateways) fixes
  where a hosted gateway attaches and what it must reuse; its accounts, custody,
  pricing and data policy are not specified here.

## Today and target

| Concern                 | Today                                                                                                                                                                                        | Target                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Seller logic            | In `packages/node`; `apps/node` holds the 66-line seller daemon plus its status, registration, GitHub verification, service and update commands, not a thin CLI                              | In a seller package; `apps/node` becomes a thin command line (step 6)              |
| Buyer logic             | In `packages/buyer`; `apps/node` keeps argument parsing and process lifecycle (`buyer-*.ts`)                                                                                                 | In a buyer package; `apps/node` (`buyer-*.ts`) is a thin command line              |
| Buyer commands          | `gyblos buyer <command>` in the released executable; from a checkout, the `pnpm buyer*` scripts run it                                                                                       | `gyblos buyer <command>` in the released executable                                |
| `packages/node`         | Both roles in one package: 44 `buyer-*` and 19 `seller-*` modules, the buyer-owned `catalog-*` network projection, `config.toml`, receipts and agent setup                                   | A shared node kit with nothing specific to one role (step 6)                       |
| Desktop app             | Bundles `apps/buyer` as a utility process, keeps its own Chat budget and permission state in `desktop-x402-v1.json`, and imports `@gyblos/node` modules and none of `@gyblos/buyer`          | A client of the buyer's local API; holds no financial state (step 7)               |
| Local control           | Local buyer routes (`buyer-api` in `@gyblos/protocol`), served by a local listener that the desktop app and the CLI both start; the operator token is a private file in the buyer home       | One versioned local operator API per role, usable without the desktop app (step 7) |
| Machine-readable output | `--json` on the seller and global commands, `logs`, `seller promo list`, `buyer sellers`, `buyer chat` and `buyer channels`; a failed `buyer chat` turn and `buyer withdraw` also print JSON | `--json` on every command, with codes from the owning catalog (step 3)             |
| Agent access            | Inference through delegated keys; setup for four coding tools                                                                                                                                | The same, plus every operator task through the CLI or the local operator API       |

## Target shape

```mermaid
flowchart TB
  subgraph surfaces [Surfaces]
    cli["gyblos CLI<br/>text or --json"]
    desktop["Desktop app<br/>client only"]
    agents["Operator agents<br/>CLI --json, later MCP"]
    tools["Coding tools<br/>delegated key"]
  end

  subgraph local [Local contracts, loopback only]
    operator["Local operator API<br/>operator token, versioned in protocol"]
    inference["Inference endpoint<br/>OpenAI Chat Completions and Responses<br/>Anthropic Messages"]
  end

  subgraph roles [Role packages: runtime and operations]
    seller["Seller"]
    buyer["Buyer"]
  end

  kit["Shared node kit<br/>roles, home, lifecycle, receipts, diagnostics"]
  lower["Adapters, inference, core, protocol<br/>unchanged"]

  cli --> operator
  cli -. "in process, offline commands" .-> seller
  cli -. "in process, offline commands" .-> buyer
  desktop --> operator
  agents --> operator
  tools --> inference
  operator --> seller
  operator --> buyer
  inference --> buyer
  seller --> kit
  buyer --> kit
  kit --> lower
```

Dependency direction stays downward: surfaces → role packages → shared node kit
→ adapters and inference → core → protocol.

## Components

### Role packages

A role package owns everything that role does and exposes it two ways: a runtime
with a lifecycle, and a set of operations.

| Package | Owns                                                                                                                                    |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Seller  | Offers, control, free execution, payment sessions, publication, registration, seller status and the seller's `config.toml`              |
| Buyer   | Discovery state, seller selection inputs, the offer race, routing, payment sessions, recounting, buyer API keys, the inference endpoint |

Rules:

- A role package imports the shared node kit, adapters, inference, core and
  protocol. It never imports the other role package or an app.
- Importing it starts nothing. Engines, sockets, timers and wallets start in
  lifecycle functions.
- It never reads `process.argv`, writes to standard output or exits the process.
  Those belong to the executable.

The package names are provisional and are settled when the split is made.

### Shared node kit

What both roles need and neither owns: role keys and role files, the local home
layout, the node lifecycle, receipt orchestration and storage, the receipt
uploader, diagnostics and telemetry startup. The target is that it contains no
seller-only or buyer-only policy. Today `packages/node` still holds 44 `buyer-*`
and 19 `seller-*` modules, and step 6 moves them out. It also holds the network
catalog projection (`catalog-*`): read-only discovery reads that the buyer owns
and the desktop app uses from the kit, because the desktop app may not import
`@gyblos/buyer`. That projection moves with the buyer package in step 6, or
behind the buyer API in step 7. Catalog reads are read-only and never authorize
inference; paid inference still needs a payment session. `pnpm node-kit:check`
freezes that set until step 6: a new role-named module fails the check, and a
removed one is dropped from `tooling/node-kit-baseline.json` so the ratchet
shrinks as the split happens.

### Operations

An operation is the unit every surface shares.

- **Input** arrives as `unknown` and is validated at the boundary.
- **Result** is a discriminated value: success with typed data, or failure with
  a code from the owning package's catalog. No operation throws for an expected
  failure.
- **No presentation.** An operation returns data. It prints nothing and formats
  nothing for a terminal.
- **No secrets in results.** A result never carries a private key, the operator
  token, a signed payment payload or a value read from the environment. A
  delegated key appears once, in the result of the operation that creates it.
- **Stable JSON.** The serialized result is a contract: field names and codes
  change only with a version change.
- **Safety is unchanged.** An operation never retries a payment, clears a
  journal or releases a lock to succeed. Uncertain payments still block further
  calls until reconciled ([recovery.md](recovery.md)).

An initial subset, to show the shape. The full set is every seller and buyer
command that exists when the step lands, under the names decided there:

| Role   | Operations                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------- |
| Seller | `init`, `start`, `status`, `doctor`, `register`, `service install`, `service uninstall`, `config validate`            |
| Buyer  | `init`, `start`, `status`, `keys create`, `keys list`, `keys revoke`, `agent setup`, `reconcile`, `withdraw`, `trust` |

### Command line

- One executable, `gyblos`, carries both roles: `gyblos seller <command>` and
  `gyblos buyer <command>`. The seller starts with `gyblos seller start`;
  `gyblos start` is removed, not kept as an alias. The installers (`install.sh`,
  `install.ps1`) reinstall the service on every run and update, so an updated
  seller gets the new definition; the Windows service's supervisor starts the
  seller with the release's own arguments. A service defined by an older release
  (for example after an npm update) or by the retired checkout-only entry that
  predates `bin.ts` is not rewritten: `gyblos seller status` asks to reinstall
  it and `gyblos seller service restart` refuses it. The seller image keeps its
  `start` verb, which its entrypoint runs as `seller start`, so existing compose
  files are unchanged; the documented commands use `gyblos seller start`.
- Every command prints exactly one JSON document, the operation result, on
  standard output with `--json`, and text for a person without it. The seller
  and global commands accept `--json` today; step 3 extends it to the buyer
  commands and makes every failure emit a document.
- The exit code is `0` on success and nonzero on failure.
- Every command runs without a terminal: each prompt has a flag or an
  environment variable, and a missing required value is a failure with a code,
  never a hang (step 3).
- Commands that need no running daemon (`init`, `doctor`, `config validate`)
  call the operation in process. Commands that act on a running role call its
  local operator API.

### Local operator API

The control contract of a running role. It replaces the desktop-only wiring.

- Listens on loopback only, checks the `Host` header and rejects any request
  that carries an `Origin`.
- Authenticated by the operator token. A delegated key never grants an operator
  action.
- The operator token is a private file in the buyer home, readable only by the
  owning user, on every platform; the desktop receives it over IPC. Any process
  running as that user can read it; that limit is stated to the operator.
- Its routes, request and response shapes, and error codes are defined in
  `packages/protocol` and covered by golden vectors, like every other contract.
- It is separate from the inference endpoint, which keeps serving OpenAI Chat
  Completions, OpenAI Responses and Anthropic Messages to delegated keys
  ([buyer-api-keys.md](buyer-api-keys.md)).
- It exposes the role's operations and nothing else. It carries no prompt, no
  response and no signed payment payload.

### Desktop app

- It will be a client of the buyer's local operator API and inference endpoint,
  starting the same buyer the CLI starts and stopping it on quit (step 7). Today
  it runs the buyer as a utility process and calls its own x402 layer.
- The target is that it keeps only what belongs to a window: conversations,
  drafts, appearance and the protected wallet's custody, with budgets,
  reservations, journals and keys read from the buyer (step 7). Today it
  persists its own Chat budget and reservation in `desktop-x402-v1.json`.
- The renderer keeps no network access (`connect-src 'none'` in the CSP) and
  receives the wallet's private key only through an explicit, confirmed IPC
  call.
- The app stays buyer-only. The contract covers both roles, but the app does not
  offer selling; this is revisited after the mainnet launch.

### Agents

- **Buying inference** already works: a delegated key with a spending limit on
  the inference endpoint.
- **Operating a role** uses the CLI with `--json` first. A Model Context
  Protocol server over the same operations is a later surface and adds no logic.
- An agent never receives the operator token through a tool result, a log or a
  generated configuration file.

## Routing and gateways

Three different things are often called a router or a gateway. They sit at
different places and only one of them is new.

| Name           | What it is                                                                                                             | Where it runs                       | Status                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------- |
| Router         | The selection logic: hard filters and weighted sampling of the eligible set. A pure function, today in `packages/core` | Inside every buyer, local or hosted | Exists (`selectSellers`)  |
| Local gateway  | The buyer's inference endpoint on loopback: OpenAI and Anthropic compatible, paid by a delegated key                   | The buyer's own machine             | Exists                    |
| Hosted gateway | The buyer package run as a service with a public endpoint, for clients that cannot run a local process                 | Gyblos or any third party           | Future; not designed here |
| Ranking source | A service that returns signed seller recommendations from network-wide data. It never sees a prompt                    | Gyblos or any third party           | Future; not designed here |

```mermaid
flowchart LR
  local["Agent or app<br/>that can run a process"]
  remote["Agent or app<br/>that cannot"]

  subgraph machine [Buyer's machine]
    lgw["Local gateway<br/>inference endpoint"]
    lbuyer["Buyer package<br/>router, sessions, recount"]
  end

  subgraph hosted [Hosted gateway]
    hgw["Public endpoint"]
    hbuyer["Buyer package<br/>same code, gateway policy"]
  end

  rank["Ranking source<br/>recommends only"]
  sellers["Sellers"]

  local --> lgw --> lbuyer
  remote --> hgw --> hbuyer
  lbuyer -- "Iroh, pays the seller directly" --> sellers
  hbuyer -- "Iroh, pays the seller" --> sellers
  rank -. "signed recommendations" .-> lbuyer
  rank -. "signed recommendations" .-> hbuyer
```

Rules that hold for all of them:

- **One router.** A hosted gateway runs the same selection function with its own
  policy. No gateway reimplements filters, the offer race or recounting.
- **A gateway is a host, not a stack.** It composes the buyer package, exactly
  as the CLI and the desktop app do. This is why buyer logic left `apps/buyer`
  for `packages/buyer`.
- **A ranking source only recommends.** The buyer applies every hard filter
  itself, verifies each seller independently and pays the seller directly. A
  recommendation never widens a permission, replaces a selection silently or
  authorizes spending.
- **The local path needs no third party.** A buyer keeps working with local
  selection alone when no ranking source or hosted gateway is reachable.
- **Privacy differs and is stated.** On the local path only the chosen seller
  sees a prompt. A hosted gateway also sees it. That difference is disclosed to
  the client, never implied away.

What a hosted gateway adds that no local buyer has, and that needs its own
design before any implementation: a public listener (everything else here is
loopback only), accounts and per-client spending, who holds the funds that pay
sellers, abuse limits, and a data policy.

### Router contract

The router will move to a package of its own, `packages/router`, extracted from
the selection functions in `packages/core` (step 9). Third-party routers are not
built yet. The contract below is fixed now so that adding one later is a new
adapter and not a redesign.

Selection has two stages, and only the second is replaceable:

| Stage     | Does                                                                                                                              | Owner                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Admission | Hard filters: live records, model and reasoning level, price ceilings, badge, retention, cooldown, pin. Produces the eligible set | The buyer, always        |
| Ranking   | Orders the eligible set and may explain why                                                                                       | A router, chosen by name |

After ranking, the buyer continues as today: the offer race, quote verification,
payment and recount are not part of the router.

The `Router` port will be declared in `packages/protocol`, next to the other
plugin ports (step 9). Today selection is `selectSellers` in `packages/core` and
buyer routing is `createBuyerRouter` in `packages/node`; there is no port yet. A
router receives:

- the request shape: model, reasoning level, token limits and price ceilings;
- the eligible candidates: owner, NodeId and signed listing;
- a seed for any randomness, so a choice can be replayed.

It returns an ordered list of NodeIds, a reason code per candidate and its own
name and version. It never receives prompt content, keys, wallet state or the
buyer's private history.

Rules the buyer enforces on every router, local or not:

- A returned NodeId outside the eligible set is discarded. A router cannot add a
  seller, widen a ceiling, override a pin or authorize spending.
- A router cannot lower the reasoning level the buyer asked for. Candidates at
  the exact level stay ahead of downgrades whatever order a router returns, and
  the offer race never accepts a downgrade while an exact-level offer is pending
  or available.
- A router has a deadline. On a timeout, an error or an empty answer the buyer
  falls back to the built-in router. A router failure never fails a request.
- A router is never asked again for a paid request that may already have been
  sent.
- Each choice records which router and version made it, without content, so
  routers can be compared on cost, failures and latency.
- The buyer picks its router by name in its own configuration. The built-in
  router is the default and needs no third party.

Packages:

| Package           | Holds                                                                                                                   | When          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------- |
| `packages/router` | Admission, the built-in ranking, its parameters in one versioned public file, and a simulator that replays network data | Step 9        |
| `router-*`        | An adapter per external router, implementing the same port. It joins the adapter families in the boundary rules         | Router market |

A third-party router is a remote service behind a `router-*` adapter, and it
only recommends. There are no local router plugins: third-party code never runs
in the process that holds the buyer's keys.

A third party can also publish a preference file: weights, limits, and allow and
block lists. The buyer parses it as data, validates it and applies it with the
built-in router. It is never executed.

A remote router does not receive the buyer's private history. Whether a buyer
may choose to share it is left to the router market design.

Left to the router market design, and not needed to keep the plug-in point open:
how ranking providers are discovered and identified, the signed wire format of a
recommendation and its golden vectors, the price and unit of a recommendation
and how it is paid, and how routers are evaluated publicly.

## Invariants

Invariant 1 is enforced by `pnpm boundaries`, invariant 2 by the
`gyblos/no-process-globals` lint and part of invariant 6 by the diagnostics
privacy tests. The rest have no check yet and are verified by review; invariant
7 is contradicted by today's code, and 3 is partial.

1. No app imports another app. No role package imports the other role.
2. No package below the apps reads `process.argv`, writes to standard output,
   calls `process.exit` or sets `process.exitCode`. Packages write to stderr
   legitimately; the callers that run a module as an entrypoint pass the entry
   path in.
3. Every command has a `--json` form whose output parses as one document and
   matches the operation's result contract. The seller and global commands
   accept `--json` today, and a failed `buyer chat` turn and `buyer withdraw`
   still print a document; step 3 closes the remaining buyer gap.
4. Every failure code in a result comes from one owning catalog.
5. The local operator API accepts only loopback hosts and the operator token.
6. No result, log or diagnostic contains a key, a token or a payment payload.
   The one exception is the result of the operation that creates a delegated
   key, which carries that key once; no log or diagnostic ever does.
7. The desktop app stores no budget, reservation or journal of its own. Today it
   persists a budget and a reservation in `desktop-x402-v1.json`; step 7 moves
   them to the buyer.

## Sequence

Each step is its own change. Structural moves and behavior changes never share
one, and every structural step preserves wire values, journals and private
paths. Step numbers are stable names; the table is in the order of work.

| Step | Change                                                                                                                                 | Kind       | When                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------ |
| 1    | One buyer entry with subcommands; the existing scripts point to it                                                                     | Behavior   | Done                     |
| 5    | Move buyer orchestration from `apps/buyer` into a buyer package                                                                        | Structural | Done                     |
| 2    | The released executable includes the buyer as `gyblos buyer`, importing that package, and the seller starts with `gyblos seller start` | Behavior   | Done                     |
| 3    | `--json` and non-interactive operation on seller and buyer commands                                                                    | Behavior   | After step 2             |
| 4    | Remove v1 signed offers, which no product path uses                                                                                    | Removal    | Done                     |
| 7    | Complete the local operator API in protocol and move the desktop app onto it                                                           | Behavior   | After step 3             |
| 8    | Agent tool surface over the same operations                                                                                            | Behavior   | After step 7             |
| 6    | Split `packages/node` into the seller package, the buyer package and the shared node kit                                               | Structural | After the mainnet launch |
| 9    | Extract seller selection from core into `packages/router`, split into admission and ranking behind the `Router` port                   | Structural | After the mainnet launch |

Steps 5, 2 and 3 give an agent a buyer without a window.

## Decisions

| Decision                                        | Outcome                                                                                                                                                  |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How the buyer reaches the released executable   | Through a buyer package that the executable imports (step 5 before step 2), not by bundling two app entry points.                                        |
| Top-level seller commands                       | Renamed: `gyblos seller start`, with no `gyblos start` alias. Installers reinstall the service; status flags an older definition and restart refuses it. |
| Where a headless buyer keeps the operator token | A private file in the buyer home.                                                                                                                        |
| When to split `packages/node`                   | After the mainnet launch.                                                                                                                                |
| Whether the desktop app can run a seller        | Not for now; it stays buyer-only.                                                                                                                        |
| How a third-party router takes part             | As a remote service that only recommends. No local plugins; local preferences are data files.                                                            |

One question stays open for the router market design: whether a buyer may choose
to share its private history with a remote router.
