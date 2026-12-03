# Buyer gateway

**Status: Proposed until the founder signs off on the items listed under
[Founder sign-off](#founder-sign-off); this banner and the matching rows in
[public decisions](public-decisions.md) and the
[target architecture](target-architecture.md#decisions) change to Decided in the
same PR, before it merges.** This page is the design gate for the buyer gateway.
Nothing here is implemented until the code and
[architecture.md](architecture.md) say so. It records the architecture decision,
the credential and privacy model, the threat model with its abuse controls, and
how the gateway verifies the buyer behind it and answers clients.

The buyer gateway lets a buyer's owner share their inference endpoint with other
people, agents and services that cannot reach the owner's loopback address. It
is a thin public edge in front of an unchanged local buyer:

```mermaid
flowchart TB
  client["Remote client<br/>delegated key gyb_..."]
  front["TLS front<br/>Caddy or a tunnel provider"]
  subgraph machine [Operator's machine]
    edge["Buyer gateway (edge)<br/>allowlist, sanitization, limits<br/>no credentials, no retries, no cache"]
    buyer["Buyer, unchanged<br/>loopback only, sole financial authority"]
  end
  sellers["Sellers"]

  client -- HTTPS --> front
  front -- "HTTP to 127.0.0.1" --> edge
  edge -- "HTTP to 127.0.0.1:4031 or :4033" --> buyer
  buyer -- "Iroh, pays the seller directly" --> sellers
```

The page has three parts:

1. [Architecture](#part-1-architecture) (issue #839): the shape, credentials,
   free-mode refusal, code placement, branching and the data policy.
2. [Threat model and abuse controls](#part-2-threat-model-and-abuse-controls)
   (issue #840): every expected attack, its decision, and the control table.
3. [Verification, control plane and responses](#part-3-verification-control-plane-and-responses)
   (issue #841): the upstream probe, version skew, the response-field policy and
   the error mapping.

Implementation issues #843 to #849 consume these decisions; where this page
refines one of them, [Consistency](#consistency-with-the-implementation-issues)
says so.

## Part 1: Architecture

### 1. Edge proxy, not an in-process buyer

**Decision.** The gateway is a separate process that terminates public HTTP
traffic and forwards accepted requests over loopback HTTP to an existing buyer
on `127.0.0.1`: port `4031` (`PORTS.buyerProxy`, the CLI buyer) by default, or
`4033` (`PORTS.desktopBuyer`, the desktop app's buyer) when the operator names
it. The buyer is not modified and remains the only financial authority: payment
sessions, the delegated-key ledger, reservations, reconciliation and recovery
all stay in the buyer process.

Why this works with no buyer change: the buyer's data-plane routes already
authenticate delegated `gyb_` keys and enforce each key's lifetime limit
durably. The buyer limits the signed quote ceiling to the key's remaining
allowance, reserves it durably before dispatch, and records the verified amount
before it delivers the response ([buyer-api-keys.md](buyer-api-keys.md),
`packages/buyer/src/api-key-caller.ts`, `packages/node/src/buyer-api-keys.ts`).
Everything the internet must not reach is either refused by the edge or never
forwarded.

**How this fits the target architecture.** The
[target architecture](target-architecture.md#routing-and-gateways) describes a
hosted gateway as the buyer package run as a service with a public endpoint, and
says a gateway is a host, not a stack. The buyer gateway keeps both rules: the
buyer process is the host that composes the buyer package, exactly as the CLI
and the desktop app already do, and the edge adds a public listener in front of
it without composing any buyer logic. The edge runs no router, no offer race, no
recount and no payment code. Accounts, custody and per-client billing for a
third-party hosted service remain future work (see
[Scope](#7-scope-boundaries)).

**Rejected alternatives.**

- **Compose the buyer in process.** The gateway would call `packages/buyer`
  directly, as the CLI and desktop do. It would take `buyer-runtime.lock`
  (`packages/node/src/buyer-runtime.ts`), so it could not coexist with the buyer
  the owner already runs on that home, and the internet-facing process would
  become a full buyer: wallet signer, Iroh endpoint, receipts, selection and
  journals. A defect in public request handling would then sit in the same
  process as the keys that sign payments. Rejected.
- **Thin edge plus a supervised buyer that the edge controls (Antseed).**
  Antseed's edge is not thin: it issues its own credentials, keeps budgets,
  holds and a spend ledger, and replicates the buyer's spending through a feed.
  That creates a second financial authority with its own failure modes (boot
  identifiers, cursors, dropped events, in-memory holds that do not survive a
  restart). Rejected; the buyer's ledger is the only one.
- **A generic LLM gateway (LiteLLM, Bifrost, Kong).** None of them can tell a
  paid request that may already have been sent from one that was not. Their
  retry, failover, caching and body-logging features, some on by default and
  some opt-in plugins, are exactly what payment safety and the privacy posture
  forbid; with all of them turned off, what remains is a large dependency that
  adds nothing the edge needs. Rejected.

### 2. Credential model: pass-through delegated keys

**Decision.** Clients authenticate with ordinary delegated keys created by the
buyer's owner. The edge holds no credential of its own and keeps no credential
store, no key list and no mapping from remote identities to keys. It checks only
the shape of the presented credential and forwards exactly one canonical
`Authorization: Bearer gyb_...` header. The buyer validates the key, meters it
and refuses it when revoked or exhausted.

Rules:

- The edge accepts the credential from `Authorization: Bearer <key>` (OpenAI
  SDKs) or `x-api-key: <key>` (Anthropic SDKs). Exactly one credential line must
  be present. Both headers, neither, the same header twice, an empty value or a
  scheme other than `Bearer` is refused at the edge with `GATEWAY_UNAUTHORIZED`;
  an ambiguous credential is never resolved by picking one. Duplicates are
  detected in the raw header list (`request.rawHeaders`), because Node keeps
  only the first `authorization` header in `request.headers`. The scheme is
  matched case-insensitively, as the buyer does: the edge reuses `buyerBearer`
  (`packages/buyer/src/paid-token.ts`) to extract the value, never a second
  parser.
- The presented value must match `BUYER_API_KEYS.TOKEN_PATTERN` from
  `@gyblos/protocol/buyer-api-keys` (`^gyb_[A-Za-z0-9_-]{43}$`) in full. The
  edge uses that constant, never a second pattern and never a prefix test.
- **Security invariant: the operator token can never cross the edge.** The
  operator token is 43 base64url characters with no prefix
  (`PAID_BUYER.tokenChars`, `packages/buyer/src/paid-token.ts`); a delegated key
  is `gyb_` plus 43 characters, 47 in total. A full-pattern match therefore
  rejects every operator token, even one leaked into a client configuration. A
  prefix test would not: a 43-character token that happens to begin with `gyb_`
  would pass it. A regression test pins this.
- The edge never reads the buyer's operator token file (`api-token`), the key
  ledger or any other file in the buyer's home.
- Revocation needs no edge involvement: the buyer stops authenticating a revoked
  key, so its next request gets `401 PAID_BUYER_UNAUTHORIZED`
  (`packages/node/src/buyer-api-keys.ts`).
- Key creation, revocation and review stay local. All three need the operator
  token at `/v1/gyblos/api-keys`; creation and revocation also need the
  `If-Match` policy binding. The edge never forwards that route. The desktop app
  and `gyblos buyer keys` manage keys locally; neither operation crosses the
  edge.

**Rejected alternative: gateway-issued credentials.** A gateway-side store that
maps remote credentials to buyer keys (the Antseed model) is a second identity
and spending authority. It brings back the class of defects the thin design
avoids and is rejected for this project. Multi-user identity is exploration work
(#864, #865).

### 3. Free-mode refusal

**Fact.** A buyer started without an operator token (`gyblos buyer free`) treats
every loopback caller as its owner: `owner = authorize?.(request) ?? true`
(`packages/buyer/src/api-key-caller.ts`). Behind an edge, that buyer would
accept any `gyb_`-shaped string as owner authority: no key would be checked and
no limit would apply. The allowlist would still hide the owner control routes,
but authentication would be bypassed entirely.

**Decision.** The edge refuses to serve any upstream that does not demand
authentication. Before it opens its listener, every 30 seconds, and before the
first request on every new upstream connection, it sends an unauthenticated
probe and requires the buyer's `401 PAID_BUYER_UNAUTHORIZED` answer; anything
else fails closed. The probe is specified in
[Part 3, section 1](#1-upstream-verification-probe).

Consequences:

- The gateway fronts only a buyer started with an operator token: the desktop
  app's buyer, or `gyblos buyer start`. A buyer started with `gyblos buyer free`
  cannot be shared.
- To share free models only, the owner creates a key with a limit of `0` (**Free
  only**).

### 4. Code placement and boundaries

**Decision.** One gateway runtime, two hosts, no new package and no new app.

| Code                                                                                   | Location                                                                             | Why                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gateway runtime: listener, allowlist, sanitization, limits, forwarding, upstream probe | `packages/buyer/src/gateway-*.ts`                                                    | Buyer orchestration over node. Inert on import, never reads `process.argv`, never writes to standard output, never exits. The allowlist sits beside the buyer's own route constants (`CHAT_ROUTES`) it must stay in sync with. |
| Tunnel supervision (`cloudflared` child process)                                       | `packages/buyer/src/gateway-tunnel*.ts`                                              | Process supervision, not a transport. Same inertness rules.                                                                                                                                                                    |
| Gateway codes, phases, limits and route allowlist                                      | `packages/buyer/src/constants.ts`                                                    | One canonical definition per owned value. Edge error codes are `GATEWAY_CODES`.                                                                                                                                                |
| CLI glue                                                                               | `apps/node/src/buyer-gateway-cli.ts`, `apps/node/src/buyer-tunnel-cli.ts`            | Rule `only-buyer-executables-import-the-buyer-package` (`tooling/boundaries/config.ts`) lets only `apps/buyer/` and `apps/node/src/buyer-*` import `@gyblos/buyer`.                                                            |
| Command names                                                                          | `GATEWAY` (and `TUNNEL`) in `BUYER_COMMANDS`, with `GATEWAY_COMMANDS` beside it      | The buyer package owns the command catalog.                                                                                                                                                                                    |
| Default listen port                                                                    | `PORTS.buyerGateway = 4034` in `packages/config/src/hosts.ts`                        | Ports have one owner. `4034` is unused and follows the buyer ports.                                                                                                                                                            |
| Gateway lock and status file                                                           | A `packages/config/src/home*.ts` file                                                | Those files are the only owners of local paths.                                                                                                                                                                                |
| Desktop host                                                                           | The buyer-owned desktop utility executable (`apps/buyer`), started in a gateway mode | Desktop supervises, never implements; see below.                                                                                                                                                                               |

Rules for the runtime:

- The gateway takes its own process lock, never `buyer-runtime.lock`: it is not
  a buyer. Two gateways cannot share one home.
- **Gateway home.** Like every command, the gateway uses `GYBLOS_HOME`; its own
  lock and status file live in a gateway directory inside it, named in a
  `packages/config/src/home*.ts` file (#843). On a desktop or a personal machine
  that is the same home as the buyer's. On a server, the gateway runs as its own
  operating-system user with its own home, so it cannot read the buyer's files
  (see T7). The gateway reads nothing in the buyer's directories either way.
- The upstream is configured as a port, not a URL. The host is always
  `127.0.0.1`. The edge refuses any non-loopback upstream by construction.
- The edge listens on `127.0.0.1` only. Version 1 has no option to bind a wider
  address; public exposure and TLS belong to the front (Caddy, a tunnel), which
  the operability milestone documents (#854, #857).
- Version 1 reads no environment variable. Any later one goes in
  `NODE_ENVIRONMENT` or the owning constants, and output names a variable, never
  its value.

**Desktop host.** The desktop app may not import `@gyblos/buyer`, and the only
cross-app build exception stages exactly `apps/buyer/src/desktop-worker.ts`. The
desktop therefore starts the gateway as a second utility process from that same
staged executable, with a gateway mode argument, rather than adding a new staged
entry. This keeps the exception unchanged. If #859 finds that impossible, a new
exception needs founder approval and a matching change to `AGENTS.md` and the
boundary checker in the same PR.

**Rejected alternatives.**

- **`packages/gateway`.** A new package needs its own layer in
  `tooling/boundaries/config.ts`, with checker tests, mapped above
  `packages/buyer` so that it can use the buyer's route constants and
  formatters. That is cost without benefit over `gateway-*.ts` files in the
  buyer package, which already sit at the right layer.
- **`apps/gateway`.** It cannot import `@gyblos/buyer` without changing the
  reviewed boundary pattern, and the project decision is one runtime with two
  hosts, not a second user-facing app.
- **The tunnel client as a `transport-*` adapter.** Adapters implement a port in
  protocol and never import node, buyer or apps. Supervising `cloudflared` is
  process lifecycle, not a transport port, and composition would still have to
  happen in the buyer. Rejected.

### 5. Branching and merge strategy

**Decision (founder sign-off required).**

- **Integration branch.** `gilbertsahumada/buyer-remote-gateway-api` is the
  integration branch for the whole project. It exists on `origin`. No gateway PR
  targets `develop`; every implementation PR targets the integration branch.
- **Merges into the integration branch.** Merge commits only, never squash, and
  only with explicit founder approval for each PR, as for `develop`. Hosted CI
  does not run on PRs into this branch (CI runs on PRs into `develop` and
  `main`), so each PR reports exact-head local `pnpm check` counts, the
  three-reviewer review required by `AGENTS.md`, and that every automated review
  of its current head has been read, like a stacked child PR.
- **Keeping in sync with `develop`.** A maintainer merges `develop` into the
  integration branch through a PR with a merge commit, at least once a week and
  always before the final PR. Pushed commits are never rebased or rewritten.
  Conflicts are resolved in that sync PR, which contains nothing else. A sync PR
  reports exact-head local `pnpm check` counts and the automated reviews of its
  head; one that resolves conflicts also gets the three-reviewer review.
- **Structural and behavior changes stay separate** inside the integration
  branch too. For example, generalizing service installation from the seller to
  both roles (#852) is its own structural PR.
- **Merging to `develop`.** One PR from the integration branch into `develop`,
  with a merge commit, after all of these hold:
  1. The mainnet launch is complete and the founder has opened post-launch
     merges.
  2. The CLI edge milestone is complete on the integration branch (#843 to #849)
     and the end-to-end harness (#850) passes.
  3. The response-field decision in [Part 3, section 4](#4-response-policy) is
     resolved: the buyer-side minimization has landed, or the founder has
     accepted the documented disclosure.
  4. Repository docs and the docs site, English and Spanish, describe the
     gateway, including `reference/data-and-privacy`.
  5. `pnpm check` passes on the combined head, hosted CI passes on that PR, the
     three-reviewer team and every automated review have been read, and the
     founder approves the merge.
  6. The PR says `Closes #N` for every issue it completes.
- After that merge the integration branch is retired; later milestones (tunnel
  operability, desktop remote access) target `develop` as ordinary PRs.

### 6. Privacy and data policy

#### What changes for the people who use a shared gateway

On the local path only the chosen seller sees a prompt. Through a gateway, every
request also passes through the computer that runs the gateway and the buyer, so
the gateway's operator can technically read prompts and responses. With a
tunnel, the tunnel provider terminates the encrypted connection before it
reaches the gateway, so it can technically see the traffic too, including each
client's API key. Gyblos discloses this every time sharing is set up and never
implies it away.

#### Disclosure texts

These texts are the canonical wording (founder sign-off required). The docs
site, the CLI and the desktop app reuse them; translations keep the meaning.

**Canonical statement** (docs site, `reference/data-and-privacy`, English and
Spanish, in the same PR as the first implementation that a user can run):

> A buyer gateway lets other people use your buyer from anywhere. Every request
> they send passes through the computer that runs the gateway, so whoever
> operates that computer can technically read their prompts and responses, in
> addition to the seller that answers. Gyblos records no prompts or responses at
> the gateway, but people using a shared gateway are trusting its operator, not
> only the seller. With a tunnel provider such as Cloudflare, the provider ends
> the encrypted connection before it reaches the gateway, so it can technically
> see the traffic too, including the API keys clients send.

**CLI**, printed once to standard error when `gyblos buyer gateway start` begins
listening, and included as a field in its `--json` result:

```text
Sharing: requests through this gateway pass through this computer. You can technically read their prompts and responses. Tell the people you give a key to.
```

When a tunnel is in use, the tunnel command adds:

```text
Sharing: the tunnel provider ends the encrypted connection before this computer, so it can technically see this traffic, including the API keys clients send.
```

**Desktop**, a confirmation shown each time the owner turns sharing on (the
wording is final only after the visual proposal is approved, #858):

> **Share your buyer?**
>
> People with a key you share can use your buyer from anywhere, up to that key's
> limit. Their prompts and responses pass through this computer: you can
> technically read them, and so can the seller that answers. Gyblos does not
> record them. Tell the people you share a key with.

With a tunnel, the dialog adds: _Cloudflare ends the encrypted connection before
it reaches this computer, so it can technically see this traffic too, including
the API keys people send._

**For the person receiving a key**, included with the copied Base URL and key
whenever the desktop app or the docs show how to share one:

> This endpoint is run by the person who gave you this key. Your prompts and
> responses pass through their computer and can technically be read by them and
> by the seller that answers. If the endpoint uses a tunnel provider, the
> provider can technically see them too, and your key.

#### What the gateway records

- **Never:** request or response bodies or any fragment of them, prompts, model
  output, key secrets, the operator token, any credential header value,
  environment values, raw upstream error messages, serialized exceptions, or the
  public URL in routine logs.
- **Bounded metadata only**, through the shared runtime diagnostic envelope with
  gateway-owned code and phase catalogs ([diagnostics.md](diagnostics.md)): the
  canonical route identifier, the status class, the catalog code, coarse timing,
  and a short prefix of the SHA-256 digest of the presented key. The prefix is
  logged only for a credential that matches the full delegated-key pattern: a
  malformed value may be another secret pasted by mistake, and a digest prefix
  would let someone confirm a guess offline.
- **Client addresses** live in memory only, for the duration of a rate-limit
  window, and are never written to a log or diagnostic.
- **No persistence of requests.** Version 1 has no gateway database, no request
  table and no stream spill to disk. Response bytes the edge reads and discards
  after a client leaves ([T10](#threats-and-decisions)) are never stored.
  Diagnostics follow the existing local retention and never leave the machine.
- **Process-local key evidence.** While it runs, the edge keeps bounded counters
  for each digest prefix after the buyer has answered one of its requests with a
  status other than 401: upstream responses below 400, upstream 4xx refusals,
  refusals by gateway origin, rate and concurrency refusals, peak in-flight
  requests, and first and last evidence times. Random keys that receive 401
  create no lasting rows. They are exposed only through the owner-only `status`
  report. Because the edge never parses response bodies, upstream outcomes are
  counted by status class rather than exact `BUYER_KEY_*` body code; upstream
  5xx failures are not buyer refusals. If host clock movement makes a row's time
  order inconsistent, status fails closed rather than presenting corrupt
  evidence. The counters are not a request database and restart with the
  process.
- The buyer behind the gateway is unchanged: its receipts, telemetry and
  diagnostics behave as for local clients and carry no prompts.

**Rejected:** opt-in content logging, unbounded default retention, and stream
resume that keeps the output after a disconnect, spills it to disk and replays
it to a retry (Antseed). Each conflicts with the privacy posture, and replaying
output also conflicts with payment-uncertainty semantics. The edge's
read-and-discard rule (T10) is not resume: it lets the buyer finish and record
the request, and keeps no byte of the output.

### 7. Scope boundaries

In scope for milestones 2 to 4: the CLI edge (`gyblos buyer gateway`), its abuse
controls, tunnels, service installation, status, and desktop supervision of the
same runtime.

Out of scope for milestones 2 to 4, and not to be built under this design:
workspaces, members and organizations; per-workspace custody; an administrative
console; top-ups in the style of x402 per-request payments; stream resume;
response caching; header-based sub-attribution; key provisioning through the
edge; and any per-request payment path. Paid inference uses payment sessions
only. The exploration issues (#862 to #866) may propose some of these later as
their own designs.

## Part 2: Threat model and abuse controls

The gateway turns a loopback-only endpoint into an internet-facing one where
every accepted request can spend the operator's money, up to a delegated key's
lifetime limit. The buyer protects itself against DNS rebinding by answering
`421` to any non-loopback `Host` (`packages/runtime/src/loopback-host.ts`), and
against browsers by refusing an `Origin` on its inference and control routes
(`packages/buyer/src/chat-admission.ts`, `packages/buyer/src/desktop-api.ts`; a
`400` after authentication on inference routes; `GET /v1/models` and
`count_tokens` with an `Origin` fall through to chat admission and get the same
`400`). The edge rewrites `Host` on the buyer's behalf, so it becomes the
enforcement point for everything those guards protected, and it applies them
more strictly than the buyer (T5).

Volumetric denial of service is not designed here. It belongs to the front
(Cloudflare, Caddy and the host's network) and is transferred to it.

### Threats and decisions

| #   | Threat                                           | Decision                                                      |
| --- | ------------------------------------------------ | ------------------------------------------------------------- |
| T1  | Leaked delegated key                             | Mitigate; residual risk accepted                              |
| T2  | Unauthenticated internet noise                   | Mitigate                                                      |
| T3  | Resource exhaustion                              | Mitigate; volumetric part transferred                         |
| T4  | Concurrency starvation                           | Mitigate                                                      |
| T5  | Browser-originated abuse                         | Mitigate: non-browser posture                                 |
| T6  | Host and header smuggling                        | Mitigate                                                      |
| T7  | Operator token and buyer home exposure           | Mitigate; same-user residual risk accepted on desktops        |
| T8  | Tunnel-specific exposure                         | Mitigate and transfer                                         |
| T9  | Response-information leakage                     | Accept for edge v1; buyer-side minimization for two fields    |
| T10 | Cross-client availability through payment review | Mitigate at the edge; residual risk accepted; buyer follow-up |

**T1. Leaked delegated key.** A key is a bearer credential; anyone holding it
can spend it from any address. Blast radius: the key's remaining lifetime limit,
which has no automatic reset and cannot be raised, plus the capacity the key can
occupy. The per-key rate and concurrency limits below bound how fast it can be
drained and how much capacity it takes; the buyer's per-request caps bound each
request. Detection: the owner sees the key's spending in the desktop app, and
gateway diagnostics show per-key-prefix refusal codes. Response: revoke the key;
the buyer refuses it on the next request with no edge change. Residual risk
accepted: a key is a bearer credential, so the owner gives each person their own
key with a low limit.

**T2. Unauthenticated internet noise.** Scanners, path probes and credential
stuffing with random `gyb_`-shaped strings. Every unknown route is a cheap 404;
every malformed or missing credential is a cheap 401 at the edge; neither
contacts the buyer. A well-formed key the buyer has not yet accepted draws on
its address's unauthenticated bucket before it is forwarded, and a 401 from the
buyer counts toward the address's failure limit. Such a key creates no lasting
per-key state, only an in-flight counter while its requests run, so random keys
cannot fill the key table ([Client identity](#client-identity)). Guessing a
256-bit key is not a practical attack.

**T3. Resource exhaustion without spend.** Oversized bodies are refused from the
declared length and counted during reading. Slow headers, slow bodies and idle
keep-alive connections hit the header, body and keep-alive timeouts. Every
refusal sent before the body is read closes the connection, so the edge never
drains an unbounded body. Request bodies are buffered before forwarding, so the
global connection cap bounds that memory at about 256 × 384 KiB, or 96 MiB. A
client that stops reading a stream is disconnected after a write stall; the edge
keeps reading the upstream response and discards it (T10), so the request still
occupies its slots until the buyer finishes. `GET /v1/models` and
`POST /v1/messages/count_tokens` are free but share the per-key and per-address
rate limits (the buyer also caches model context reads for 30 seconds). A
request with a huge `max_tokens` can only reserve its own key's allowance; the
buyer clamps output to the chosen seller and limits the quote to the key's
remaining allowance. Its effect on shared channel collateral is bounded by the
per-key concurrency cap and by the owner's own per-response limit, which the
buyer enforces.

**T4. Concurrency starvation.** The buyer admits at most four active or queued
chats in total (`FREE_BUYER.maxHttpRequests`) and executes one or two at a time.
The edge caps each well-formed key, verified or not, at two in-flight inference
requests and the whole edge at three, one less than the buyer's admission,
failing fast with 429 rather than queuing. One key can therefore hold at most
half of the buyer's admission slots, and remote clients together can never take
the last slot, which stays for the owner's own tools and Desktop Chat. A request
whose client has gone keeps its slots until the buyer finishes it (T10), so
disconnecting does not free capacity for an immediate retry.

**T5. Browser-originated abuse.** The edge serves non-browser clients only. A
request to an allowlisted route or `/healthz` that carries an `Origin` header is
refused with `GATEWAY_BROWSER_REFUSED`, before authentication; an unknown route
answers 404 first ([Order of checks](#order-of-checks)). That is stricter than
the buyer, which refuses `Origin` with a 400 only after authentication. The edge
never sends CORS headers, and `OPTIONS` is not on the allowlist, so every
preflight fails. Because a request must carry `Authorization` or `x-api-key`, a
browser always preflights it, so a malicious page cannot use a victim's key
through the victim's browser. Rejected: a per-key `Origin` allowlist, which
would need per-key configuration at the edge, that is, a credential store.

**T6. Host and header smuggling.** The edge forwards an allowlist of headers,
never a blocklist ([Request header policy](#request-header-policy)). `Host` is
rebuilt as `127.0.0.1:<upstream port>`. The edge accepts any inbound `Host`,
because the front sends the public name, and never reflects it in a response.
DNS rebinding to the loopback edge gains nothing without a key, and `/healthz`
reveals only that a gateway is present. Duplicate or ambiguous credentials are
refused, never resolved, using the raw header list. Internal headers
(`if-match`, `gyblos-*`, `x-gyblos-*`) and forwarding headers are never
forwarded. The edge re-frames every request: it buffers the body, sets
`content-length` itself and never forwards `transfer-encoding`, so no request
can be smuggled between the edge and the buyer. The query string is never
forwarded: the edge matches the path without it and sends only the canonical
path. Some buyer control routes compare `request.url` exactly
(`packages/buyer/src/desktop-api.ts`) and others strip the query; none is on the
allowlist, so no query trick reaches them.

**T7. Operator token and buyer home exposure.** Three independent controls: the
full-pattern credential check (an operator token never passes), the route
allowlist (no `/v1/gyblos/*` route is reachable), and the free-mode refusal
probe (an upstream where every caller is the owner is never served). The edge
never reads the buyer's files. Residual risk: the edge is the internet-facing
process. If it runs as the same operating-system user as the buyer, code
execution in the edge could read the whole buyer home: the operator token, the
key ledger and any wallet material stored there.

- **Servers:** the gateway runs as a separate user with its own home, which the
  deployment reference documents (#857).
- **Desktop:** the desktop app starts the gateway from the buyer's own utility
  executable, as the same user, so a separate user is not possible. This
  residual risk is accepted and stated in the desktop documentation.
- **Hardening for the CLI host:** #843 evaluates running the edge under Node's
  permission model, with file-system access limited to the gateway home and no
  child processes (tunnel supervision is a separate process). If the packaged
  executable supports it, it is adopted; if not, the decision is recorded there.

**T8. Tunnel-specific exposure.**

- **The public URL is not a secret** and is not treated as one: security rests
  on keys, never on an unguessable name, and quick tunnel addresses can be
  enumerated. Quick tunnels (`trycloudflare.com`) are for trials; persistent
  sharing uses a named tunnel or Caddy. The URL appears only in operator-facing
  status output, not in routine logs.
- **The provider sees keys and content.** The provider terminates TLS, so it
  sees every request in plaintext, including each client's `gyb_` key, not only
  prompts. Provider-side logging or a compromised provider account can therefore
  capture keys and spend them. This is disclosed
  ([Disclosure texts](#disclosure-texts)), and operators who cannot accept it
  use Caddy on their own host instead.
- **The tunnel credential is a secret.** A named tunnel's connector credential
  lets whoever holds it run another connector for the same tunnel, and the
  provider then sends that connector a share of live requests, with their keys
  and prompts. The gateway stores it as a private file in the gateway home,
  never logs, prints or returns it in status output, and passes it to the
  `cloudflared` child through a file or the child's environment, never as a
  command-line argument, which other local users can read in process listings.
  After a suspected credential leak, the operator rotates the tunnel credential
  and every key that was used through the tunnel.
- **Provider metadata headers** (`cf-ray`, `cf-ipcountry`, `cf-visitor`,
  `cdn-loop` and the like) are never forwarded to the buyer; `cf-connecting-ip`
  is read only in `cloudflare` mode, for rate-limit identity.
- **Volumetric protection** is transferred to the provider.

**T9. Response-information leakage.** Remote key holders see the buyer's
responses. Two fields describe the operator and are removed at the source by a
buyer-side change: `gyblos_payment.session` and `gyblos_payment.transaction`
([Response policy](#4-response-policy)). The other signals that reach remote
clients are accepted, because clients need them to behave correctly or because
they are inherent to sharing one buyer:

- `FREE_BUYER_BUSY` reveals that the owner or other keys are active;
- `PAID_BUYER_PAYER_LOCKED` reveals that the owner's wallet is locked;
- `BUYER_KEY_NEEDS_REVIEW` reveals that some request on this buyer has an
  uncertain payment;
- `GET /v1/models` reveals the operator's configured routes and their context
  sizes;
- response timing reveals the buyer's load.

**T10. Cross-client availability through payment review.** One remote client can
pause every other client and the owner. When a paid request is interrupted after
dispatch, the buyer keeps its key reservation, and an abandoned reservation that
automatic reconciliation cannot settle within its 10-second check puts the whole
key ledger under review (`packages/buyer/src/api-key-execution.ts`,
`packages/node/src/buyer-api-keys.ts`,
[buyer-api-keys.md](buyer-api-keys.md#persistence-and-interruption)). A key
holder with even a tiny limit could trigger that on purpose by disconnecting
mid-stream, and an edge that closed the upstream on its own timers or at
shutdown would trigger it by accident.

Decision:

- **Read and discard.** The edge never closes an upstream connection because of
  the client. When the client disconnects or stalls, the edge stops writing to
  it, keeps reading the upstream response to its end, and discards the bytes.
  The buyer then completes the request and records its exact charge against the
  disconnecting key's own allowance, instead of leaving it uncertain. The edge
  stores nothing it discards.
- **Bounded by the buyer.** Reading continues only until the buyer ends the
  response, which its own deadlines bound, with the edge's request backstop
  behind them ([control table](#control-table)). The request keeps its key,
  address and edge slots until then.
- **The edge cuts an upstream only as a last resort:** when the backstop fires,
  or when the operator forces an immediate stop. Both are documented as able to
  put the ledger under review.
- **Routine stops, residual risk accepted:** a stop that ends the process before
  the drain finishes is a forced stop. Service managers do this by default
  (systemd after 90 seconds, launchd after about 20), and so do desktop quit and
  OS shutdown. The service definitions (#852) set the stop timeout to at least
  the backstop where the platform allows it; elsewhere, stopping with requests
  in flight can put the ledger under review, and the documentation says to stop
  when `status` shows none in flight. While a drain runs, the old process holds
  the gateway lock, so a restart cannot serve again until it ends.
- **Cost, accepted:** a remote client cannot cancel a request by disconnecting;
  the key pays for the whole response. This is the price of not letting one
  client stall everyone else. An explicit cancellation that the buyer can settle
  exactly is a buyer-side follow-up.
- **Residual risk, accepted:** an uncertainty that does not come from a
  disconnect (a seller failure, a lost settlement proof) still pauses the whole
  buyer. Narrowing review to the affected channel is a buyer-side follow-up,
  proposed separately in the capacity exploration for #863.

### Client identity

Rate limits use one of two identities:

- **Key identity:** the SHA-256 digest of the presented key, held in memory. The
  secret itself is never stored; logs carry only a short prefix of the digest. A
  key gets lasting per-key state (its rate bucket) only after the buyer has
  answered a request with that key with something other than 401. Until then,
  the request draws on the address's unauthenticated bucket instead of the
  authenticated address rate, and counts against the key's in-flight cap, the
  edge admission cap and the address's in-flight cap. The in-flight counter of a
  key not yet accepted exists only while it has requests running, so there are
  at most three, bounded by edge admission, and random well-formed keys never
  fill the key table.
- **Address identity:** derived by a mode the operator sets when starting the
  gateway, because the edge always sits behind a local front and its socket peer
  is always loopback:
  - `forwarded` (default): the last `X-Forwarded-For` hop, which is the address
    the local front saw. Client-supplied earlier hops are ignored. A request
    without the header goes to the unidentified bucket.
  - `cloudflare`: `CF-Connecting-IP`, set by the tunnel command automatically. A
    request without it goes to the unidentified bucket.
  - An unparseable address goes to the unidentified bucket. IPv6 addresses are
    grouped by their `/64` prefix.

Address limits are only as strong as the front's handling of `X-Forwarded-For`.
Caddy replaces the header with the address it saw, and Cloudflare and nginx's
`$proxy_add_x_forwarded_for` append that address; in each case the last hop is
the real client. A front that passes the client's header through unchanged would
let a client choose its address, and a front that adds no header puts every
client in the unidentified bucket. The deployment reference (#857) lists the
supported fronts. The gateway reports in `status`, and records a diagnostic on
first occurrence, when requests arrive without the identity header, which
signals a misconfigured front.

**The unidentified bucket** is shared by everything that has no usable address.
It has the ordinary rate limits but is never locked out, so one client in it
cannot lock out the others. Keys the buyer has not accepted draw on its
unauthenticated bucket, so guessing keys cannot drain the authenticated address
rate that verified keys use. Verified keys inside it are separated by their
per-key limits but share that address rate. Its unauthenticated bucket is shared
too, so a client sending random keys can use up those tokens and delay the first
requests of a legitimate key that is new or whose state expired, until the key
is verified again. Both residuals are accepted, and an operator whose front
sends the identity header avoids them.

Forwarding headers are read for identity only and never forwarded upstream.

### Control table

All values are version 1 constants in `packages/buyer/src/constants.ts`, chosen
conservatively; they are tuned by release, not by flags. Where a value repeats a
buyer limit, the edge reuses the buyer's constant rather than a second literal.
Every limiter keeps its state in memory, per process; two gateways do not share
limits.

| Control                        | Mechanism                                                                                                                                      | Default                                                                                                                                 | Identity     | Failure mode                                                                                              | Configurable       | Operator sees                      |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------- |
| Listen address                 | Bind loopback only                                                                                                                             | `127.0.0.1:4034`                                                                                                                        | n/a          | Startup fails if the port is taken                                                                        | Port flag only     | Startup code                       |
| Route allowlist                | Exact method and path match                                                                                                                    | Five forwarded routes and the edge's `/healthz` (see [Routes](#routes))                                                                 | n/a          | Anything else is 404, closed                                                                              | None               | `GATEWAY_NOT_FOUND`                |
| Header size                    | Node's `maxHeaderSize`                                                                                                                         | 16,384 bytes (`FREE_BUYER.headers`)                                                                                                     | Connection   | Node's bare 431, connection closed; no envelope                                                           | None               | Diagnostic-only code               |
| Header timeout                 | Node's `headersTimeout`                                                                                                                        | 10 s (`FREE_BUYER.headerMs`)                                                                                                            | Connection   | Node's bare 408, connection closed; no envelope                                                           | None               | Diagnostic-only code               |
| Body timeout                   | An edge timer from the end of the headers to the end of the body                                                                               | 60 s                                                                                                                                    | Request      | 408 `GATEWAY_REQUEST_TIMEOUT`, connection closed, nothing forwarded                                       | None               | Diagnostic code                    |
| Keep-alive timeout             | `keepAliveTimeout`                                                                                                                             | 5 s                                                                                                                                     | Connection   | Idle connection closed                                                                                    | None               | None                               |
| Body size                      | Declared `content-length` check, then counted while reading; the body is fully buffered                                                        | 393,216 bytes (`FREE_EXECUTION.requestBytes`, the buyer's own cap)                                                                      | Request      | 413 `GATEWAY_REQUEST_TOO_LARGE`, connection closed, nothing forwarded                                     | None               | Diagnostic code                    |
| Early refusal                  | Any refusal sent before the body is read                                                                                                       | `connection: close`                                                                                                                     | Request      | The unread body is never drained                                                                          | None               | n/a                                |
| Global connections             | `server.maxConnections`                                                                                                                        | 256                                                                                                                                     | Edge         | Excess sockets closed at once                                                                             | None               | Diagnostic-only code               |
| Per-address connections        | Socket caps at the front                                                                                                                       | Front's setting                                                                                                                         | Address      | Transferred: behind a local front every socket comes from loopback                                        | Front              | Front's logs                       |
| Per-address requests in flight | Counter from parsed headers to the end of the upstream response, held requests included                                                        | 8                                                                                                                                       | Address      | 429 `GATEWAY_RATE_LIMITED`                                                                                | None               | Diagnostic code                    |
| Unauthenticated rate           | Token bucket over edge refusals by route, `Origin` or credential shape, and requests with a key the buyer has not yet accepted                 | 30 per minute, burst 10                                                                                                                 | Address      | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                                                             | None               | Diagnostic code                    |
| Authentication failures        | Count of buyer 401s for well-formed keys                                                                                                       | 10 in 10 minutes, then the address is refused for 15 minutes; never applied to the unidentified bucket                                  | Address      | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                                                             | None               | Diagnostic code                    |
| Authenticated address rate     | Token bucket over requests with a verified key                                                                                                 | 300 per minute, burst 60                                                                                                                | Address      | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                                                             | None               | Diagnostic code                    |
| Key rate                       | Token bucket over every request with a verified key that passed the address checks, edge refusals included                                     | 120 per minute, burst 30                                                                                                                | Verified key | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                                                             | None               | Diagnostic code with key prefix    |
| Key concurrency                | In-flight inference requests per well-formed key, verified or not, from forwarding to the end of the upstream response, held requests included | 2                                                                                                                                       | Key          | 429 `GATEWAY_CONCURRENCY_LIMITED`, `retry-after: 1`                                                       | None               | Diagnostic code with key prefix    |
| Edge admission                 | In-flight inference requests, fast fail, no queue, held requests included                                                                      | 3 (`FREE_BUYER.maxHttpRequests` − 1, keeping one buyer slot for the owner)                                                              | Edge         | 429 `GATEWAY_BUSY`, `retry-after: 1`                                                                      | None               | Diagnostic code                    |
| Limiter tables                 | One table per identity kind, with idle expiry and least-recently-used eviction                                                                 | Keys: 64 entries (twice `BUYER_API_KEYS.MAX_KEYS`); addresses: 10,000 entries; idle expiry 15 minutes, or the end of a lockout if later | Table        | When full, the least recently used entry is evicted; a new identity never falls into a shared bucket      | None               | Diagnostic code                    |
| Limiter failure                | Any internal limiter error                                                                                                                     | n/a                                                                                                                                     | Request      | Closed: 500 `GATEWAY_INTERNAL`, nothing forwarded                                                         | None               | Diagnostic code                    |
| Upstream connect               | TCP connect to `127.0.0.1:<upstream port>`                                                                                                     | 2 s                                                                                                                                     | Request      | 503 `GATEWAY_UPSTREAM_UNAVAILABLE`, never sent, no retry                                                  | Upstream port flag | Diagnostic code                    |
| Refused connection hold        | Retry only `ECONNREFUSED`, every 500 ms; the request keeps its slots while held                                                                | Up to 30 s                                                                                                                              | Request      | 503 `GATEWAY_UPSTREAM_UNAVAILABLE`; client disconnect ends the hold                                       | None               | Diagnostic code                    |
| Request backstop               | Total time from forwarding to the end of the upstream response; no idle timer                                                                  | `PAID_BUYER_HTTP_MS` (270 s) + `CHAT_TURN_TIMEOUT_MS` (1,421 s) + 60 s = 1,751 s                                                        | Request      | 504 `GATEWAY_UPSTREAM_TIMEOUT` before response headers; connection close after; upstream closed, no retry | None               | Diagnostic-only code after headers |
| Client write stall             | Pending bytes the client has not drained                                                                                                       | 60 s                                                                                                                                    | Request      | Client connection closed; the upstream is read to its end and discarded (T10)                             | None               | Diagnostic-only code               |
| Client disconnect              | Client socket closed                                                                                                                           | n/a                                                                                                                                     | Request      | The upstream is read to its end and discarded (T10)                                                       | None               | Diagnostic-only code               |
| Shutdown drain                 | Stop accepting; every forwarded request runs until its upstream response ends                                                                  | Bounded by the request backstop; a second stop signal, or an OS stop that ends the process, forces an immediate close                   | Edge         | Forced close cuts upstreams and can put the ledger under review                                           | None               | Lifecycle code                     |
| Upstream verification          | Unauthenticated probe expecting 401                                                                                                            | At startup, every 30 s, and before the first request on every new upstream connection; 2 s timeout                                      | Upstream     | Closed: 503 `GATEWAY_UPSTREAM_UNVERIFIED` for new requests                                                | None               | Startup and diagnostic codes       |

The diagnostic catalog is a superset of the client-facing codes: rows marked
"diagnostic-only" have a gateway code in diagnostics but send the client no
coded body. Their names are fixed with the diagnostics work (#849).

### Order of checks

Each request passes these steps in order; the first refusal ends it:

1. **Global connection cap** and Node's **header limits** (bare 431 or 408).
2. **Address identity**, then the **lockout** check (429), except for the
   unidentified bucket.
3. **Per-address in-flight** cap (429); the request counts from here until its
   upstream response ends.
4. **Route allowlist** (404), then **`Origin`** (403), then **credential shape**
   (401). Each refusal debits the unauthenticated bucket; when that bucket is
   empty, the answer is 429 instead.
5. **Authenticated address rate** (429) for a verified key; a key not yet
   verified draws on the unauthenticated bucket instead (429 when empty).
6. **Key rate** (429), for a verified key only.
7. **Body read** with the size cap (413) and the body timer (408).
8. **Key concurrency** (429), for every well-formed key, then **edge admission**
   (429).
9. **Upstream verified state** (503), then the **probe** if the upstream
   connection is new.
10. **Forward.** A buyer 401 counts toward the authentication-failure limit; any
    other answer marks the key verified.

`/healthz` passes steps 1 to 3, the `Origin` check of step 4 and the
unauthenticated bucket only.

Why fast fail and no queue in front of the buyer: the buyer already queues up to
four chats for one or two execution slots, so a deeper queue at the edge adds
memory exposure and latency without throughput. OpenAI and Anthropic SDKs retry
429 after `retry-after` by default, and such a retry is a new request that never
reached the buyer.

Why the edge has no idle timer and its backstop is so long: the buyer's request
timer is an idle timer that internal progress refreshes without sending a byte
(`httpRequestLifecycle` in `packages/buyer/src/http-diagnostics.ts`). A paid
request's seller reports progress every 10 seconds while it may run for up to 20
minutes (`AGENT_REQUEST_LIMITS.maxRequestMs`), and the buyer sends no response
header before the first text or, without streaming, before the whole answer. An
edge byte-idle timer cannot see that progress and would cut legitimate requests.
The backstop is measured from the moment the edge forwards, so it must cover
everything the buyer may do with a paid request from that moment, composed from
the buyer's own constants:

- **Before dispatch, `PAID_BUYER_HTTP_MS` (270 s).** The paid buyer executes one
  request at a time unless a session deposit is configured, while the edge
  admits three, so a forwarded request may wait for an execution slot and then
  for quote selection (`BUYER_PAID_TIMEOUTS.requestMs`, 180 s). Nothing
  refreshes the buyer's HTTP idle timer before dispatch progress begins, so that
  timer bounds the whole wait.
- **After dispatch, `CHAT_TURN_TIMEOUT_MS` (1,421 s).** The buyer's bound for
  one paid turn: the seller's 20-minute limit plus opening, receipt and margins.
- **A 60-second margin.**

That is about 1,751 s. The implementation defines it as one named constant
composed from those constants, never a literal, with a test that it stays above
their sum. The backstop exists for a buyer that stops responding: for a paid
request served by a single dispatch to a seller that behaves honestly, the buyer
ends the request first, with its coded answer and exact accounting. This is not
an absolute guarantee. When a seller refuses as busy after the buyer started
sending, and the buyer proves the request was never sent, the buyer waits or
fails over to another seller (`packages/node/src/buyer-routing.ts`, `attempt`),
which starts the pre-dispatch window again. Repeated busy refusals can therefore
take a request past the backstop, which then cuts it and can put the ledger
under review. That case is accepted as rare: it needs several sellers refusing
in turn near the end of their limits. A free stream that keeps producing text
refreshes the buyer's idle timers indefinitely and can reach the backstop;
cutting it creates no payment obligation, so that is accepted.

## Part 3: Verification, control plane and responses

Version 1 adds no control plane between the edge and the buyer. The edge has no
privileged operation, so it needs no shared secret, no internal route and no
buyer change. Everything it needs to know is learned from the buyer's existing
public behavior.

### 1. Upstream verification probe

**Probe request.** `GET /v1/models` to `127.0.0.1:<upstream port>`, with
`Host: 127.0.0.1:<upstream port>`, no credential, no `Origin`, no body. The
buyer authenticates before routing, so this request never reaches model listing,
costs nothing and reads no seller.

**Expected answer, all of:**

- status `401`;
- `www-authenticate: Bearer`;
- a JSON body whose `error.code` is `PAID_BUYER_UNAUTHORIZED`, compared with
  `PAID_BUYER_CODES.UNAUTHORIZED` from the buyer's constants.

Anything else fails the probe: `200` (a buyer where every caller is the owner),
`421` (wrong host or port), `403`, `503`, any other status or body, a reset, a
timeout after 2 seconds, or a refused connection.

**Startup ordering.**

1. Acquire the gateway lock.
2. Validate flags (port, upstream port, client address mode).
3. Probe the upstream. A refused connection is retried every 500 ms for up to 30
   s, so a gateway started with its buyer waits for it. Any other failure, or
   the end of that wait, exits with a coded startup error and a static hint, for
   example that the buyer is missing, is running without an operator token, or
   is not a Gyblos buyer.
4. Open the listener and print the sharing disclosure.
5. Report ready.

No request is ever served before the first successful probe.

**While serving.**

- The probe repeats every 30 seconds.
- On a failed probe the edge marks the upstream unverified. New requests get 503
  `GATEWAY_UPSTREAM_UNVERIFIED` without contacting the buyer; in-flight requests
  finish, because they were forwarded to a verified buyer and cutting them would
  only create uncertainty.
- The next successful probe restores service.
- **Every new upstream connection is verified.** Before the first request on a
  newly opened upstream connection, including a held request after a refused
  connection, the edge runs the probe (on its own short connection, because the
  buyer closes the connection after a 401) and forwards only if it passes. A
  reused keep-alive connection needs no new probe: a connection that stayed open
  is still to the same buyer process. A buyer that restarts closes every open
  connection, so the edge's next request opens a new one and probes first. What
  remains is the time between the probe's connection and the request's
  connection on loopback, not a probe interval.

**Rejected alternatives.**

- **A keyed `GET /v1/models` at startup.** The edge holds no key (decision 2),
  so a keyed probe would need a credential stored at the edge. Rejected; the
  unauthenticated 401 proves what matters (the buyer demands authentication),
  and a key holder's first request proves the rest.
- **A buyer health or capability route.** Not needed in version 1. If one is
  wanted later, it is defined in `packages/protocol` with golden vectors as part
  of the local operator API (target architecture step 7), loopback only, and
  authenticated by the operator token or a new least-privilege credential.
- **Periodic route previews (Antseed).** They exist to check a privileged
  protocol, which version 1 does not have.

### 2. No retry except a refused connection

The edge sends each request upstream once. The only retry is a refused
connection (`ECONNREFUSED`), the one outcome that proves the buyer never saw the
request; the hold is bounded by the control table and ends at once if the client
disconnects. Every other outcome is terminal: a connect timeout, a reset before
or after headers, a malformed response, a backstop timeout. The edge never
re-sends a body after any upstream byte, never fails over and never hedges.

This is the edge's form of the payment safety rule: once a request may have
reached the buyer, re-sending it could spend a key twice against seller payment
sessions, and the buyer could not tell. A person or agent who decides to resend
creates a new request with its own reservation; that is expected and safe.

The same rule covers the client side: the edge never closes the upstream because
the client left ([T10](#threats-and-decisions)).

**Rejected alternatives.**

- **Retrying a connect timeout.** A loopback connect that times out proves
  nothing about a buyer that may be overloaded; the edge answers 503 with
  `gyblos_never_sent: true` and lets the client decide.
- **Retrying idempotent `GET` routes.** `GET /v1/models` is free, but one retry
  rule for every route keeps the forwarding path simple and testable; clients
  retry `GET` on their own.
- **Antseed's 120-second hold.** A buyer restart takes seconds; holding a
  request for two minutes keeps client connections and buffered bodies for
  little benefit. The hold is 30 seconds.

### 3. Version skew

**Decision.** No version negotiation in version 1. The edge and the buyer ship
in the same release: the CLI runs both from one executable, and the desktop app
runs both from its bundled buyer executable. A CLI gateway in front of a desktop
buyer of another release is possible; it is protected by the probe (a buyer that
stops demanding authentication is refused), by the allowlist sync test (every
release checks the allowlist against the buyer's own data-plane routes), and by
pass-through: the edge does not interpret bodies, so body changes cannot break
it. Rejected: a protocol version header, which would need a protocol contract
and golden vectors for nothing version 1 negotiates.

### 4. Response policy

**Decision.** The edge never parses, rewrites or buffers response bodies or
stream events. Status codes pass through unchanged, response headers pass
through an allowlist, and body bytes pass through identical, with backpressure.
Parsing server-sent events at the edge to remove fields would contradict the
zero-transformation posture and add a parser to the internet-facing process.

Operator-level information that a delegated caller does not need is removed at
its source instead: a separate buyer-side change makes the buyer omit those
fields for delegated-key callers on every route, local or remote. Until it
lands, the fields reach remote key holders and are disclosed.

#### Response headers

Status codes always pass through unchanged; the buyer sends headers lazily, so
early failures keep a real status.

| Header             | Policy                                                                                        | Why                                                            |
| ------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `content-type`     | Pass                                                                                          | Distinguishes JSON from `text/event-stream`                    |
| `cache-control`    | Pass; edge-originated responses set `no-store`                                                | Streams carry `no-cache`; nothing may be cached by a front     |
| `x-should-retry`   | Pass                                                                                          | Stops SDK retries after a possible send                        |
| `retry-after`      | Pass                                                                                          | Drives correct backoff for busy and cooling answers            |
| `www-authenticate` | Pass                                                                                          | Part of the 401 contract                                       |
| `content-length`   | Pass for a fixed-length body                                                                  | Framing                                                        |
| Hop-by-hop headers | Drop (`connection`, `keep-alive`, `transfer-encoding`, `te`, `trailer`, `upgrade`, `proxy-*`) | The edge frames its own connection                             |
| Any other header   | Drop                                                                                          | Allowlist, so a future buyer header is not exposed by accident |

The edge never compresses responses.

#### Body fields

| Field                                                                                                                               | Where                                    | Policy                                                | Why                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `error.code`, `gyblos_code`, `error.gyblos_code`, `response.error.gyblos_code`                                                      | Errors, JSON and stream                  | Pass                                                  | Key holders need codes such as `BUYER_KEY_LIMIT_REACHED`                                                                             |
| `gyblos_never_sent`                                                                                                                 | Errors                                   | Pass                                                  | Tells a client a retry is safe                                                                                                       |
| `gyblos_execution`                                                                                                                  | Completions                              | Pass                                                  | Says whether the request ran free or paid                                                                                            |
| `gyblos_payment.verdict`, `maxAtomic`, `expectedAtomic`, `chargedAtomic`, `sellerAtomic`, `feeAtomic`, `refundedAtomic`, `recorded` | Completions, errors, final stream events | Pass                                                  | Describe the caller's own request and what it consumed of the key                                                                    |
| `gyblos_payment.session` (`approvedAtomic`, `cumulativeAtomic`, `depositAtomic`)                                                    | Same                                     | Pass at the edge; buyer to omit for delegated callers | `approvedAtomic` is the caller's; cumulative approval and deposit describe the operator's channel, shared by every key and the owner |
| `gyblos_payment.transaction`                                                                                                        | Same                                     | Pass at the edge; buyer to omit for delegated callers | A settlement signature identifies the operator's paying wallet on chain                                                              |
| `cooldownUntil`                                                                                                                     | Errors                                   | Pass                                                  | A timestamp that also drives `retry-after`; reveals nothing about the operator                                                       |
| `reason`, `message`                                                                                                                 | Errors                                   | Pass                                                  | Buyer-authored codes and fixed text; the buyer never copies raw seller text into them                                                |
| `gyblos_request_digest`                                                                                                             | Stream chunks                            | Never produced                                        | The buyer adds it only for `x-gyblos-payment-observation`, which the edge never forwards                                             |

The buyer-side minimization is a buyer behavior change with its own issue and
tests; the edge does not wait for it. Whether it must land before the merge to
`develop` is a founder decision (see [Founder sign-off](#founder-sign-off)); the
recommendation is yes.

### 5. Error mapping

Every buyer answer passes through unchanged: status, allowlisted headers and
body. The edge adds its own codes only for requests it refuses or cannot
complete. They live in `GATEWAY_CODES` in `packages/buyer/src/constants.ts`, the
owning package's catalog, and the same values are the gateway's diagnostic
codes.

**Envelope.** An edge refusal uses the error shape of the route it answers,
through the same formatter the buyer uses (`chatApi(path).error`): OpenAI Chat
Completions and Responses shapes on their routes, the Anthropic shape on
`/v1/messages` and `/v1/messages/count_tokens`, and the OpenAI shape on
`/v1/models`, `/healthz` and unknown routes. Every edge error carries the
catalog code, a message that is the code itself (no free text) and
`gyblos_never_sent`; the OpenAI shape also carries `type: gyblos_error`, as the
buyer's own refusals do.

**Status remap on `/v1/responses`.** The edge also applies the route's
`errorStatus`, as the buyer's `replyError` does
(`packages/buyer/src/chat-api.ts`). On `/v1/responses` an error after which a
retry is not safe (`gyblos_never_sent: false`) is sent as 400, because Codex
retries any 5xx without reading `x-should-retry`. `GATEWAY_UPSTREAM_FAILED` and
`GATEWAY_UPSTREAM_TIMEOUT` are therefore 400 on that route; a test covers both.

#### Edge-originated codes

| Code                           | HTTP                        | `x-should-retry` | `retry-after`         | `gyblos_never_sent` | Meaning                                                                       |
| ------------------------------ | --------------------------- | ---------------- | --------------------- | ------------------- | ----------------------------------------------------------------------------- |
| `GATEWAY_NOT_FOUND`            | 404                         | `false`          | none                  | `true`              | Unknown route or method; existence of other routes is not confirmed           |
| `GATEWAY_UNAUTHORIZED`         | 401                         | `false`          | none                  | `true`              | Missing, ambiguous or malformed credential; `www-authenticate: Bearer`        |
| `GATEWAY_BROWSER_REFUSED`      | 403                         | `false`          | none                  | `true`              | The request carries `Origin`; browsers are not supported                      |
| `GATEWAY_REQUEST_TOO_LARGE`    | 413                         | `false`          | none                  | `true`              | Body over the buyer's own cap; connection closed                              |
| `GATEWAY_REQUEST_TIMEOUT`      | 408                         | `false`          | none                  | `true`              | The client did not send the whole request in time                             |
| `GATEWAY_RATE_LIMITED`         | 429                         | not set          | seconds until a token | `true`              | A per-key or per-address rate limit                                           |
| `GATEWAY_CONCURRENCY_LIMITED`  | 429                         | not set          | `1`                   | `true`              | The key already has two inference requests in flight                          |
| `GATEWAY_BUSY`                 | 429                         | not set          | `1`                   | `true`              | The edge already has three inference requests in flight                       |
| `GATEWAY_UPSTREAM_UNAVAILABLE` | 503                         | not set          | `5`                   | `true`              | The buyer refused connections for the whole hold, or the connection timed out |
| `GATEWAY_UPSTREAM_UNVERIFIED`  | 503                         | `false`          | `30`                  | `true`              | The last probe failed; the operator must act                                  |
| `GATEWAY_SHUTTING_DOWN`        | 503                         | not set          | `5`                   | `true`              | The gateway is draining                                                       |
| `GATEWAY_UPSTREAM_FAILED`      | 502; 400 on `/v1/responses` | `false`          | none                  | `false`             | The connection failed after the request may have reached the buyer            |
| `GATEWAY_UPSTREAM_TIMEOUT`     | 504; 400 on `/v1/responses` | `false`          | none                  | `false`             | The request backstop fired; the request may have reached the buyer            |
| `GATEWAY_INTERNAL`             | 500                         | `false`          | none                  | `true`              | An internal edge failure before forwarding                                    |

"Not set" leaves the SDK default, which retries 429 and 503; those requests
never reached the buyer. Every answer that might follow a send sets
`x-should-retry: false`, as the buyer does. Node's own 431 and header-timeout
408 carry no envelope ([control table](#control-table)).

Once the upstream has sent response headers, the status is committed. If the
upstream connection then fails, the edge closes the client connection; it never
writes a synthetic stream event, because it does not track event boundaries.

#### Buyer codes clients will see (passed through)

| Code                                | HTTP                                              | Notes                                                                                             |
| ----------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `PAID_BUYER_UNAUTHORIZED`           | 401                                               | A well-formed key the buyer does not know or has revoked; counts toward the address failure limit |
| `BUYER_KEY_LIMIT_REACHED`           | 400                                               | Nothing was sent                                                                                  |
| `BUYER_KEY_REVOKED`                 | 403                                               | The key was revoked after this request was admitted; nothing was sent                             |
| `BUYER_KEY_EXPIRED`                 | 403                                               | The key reached its fixed expiry before reservation; nothing was sent                             |
| `BUYER_KEY_NEEDS_REVIEW`            | 503 (Chat Completions, Messages), 400 (Responses) | `x-should-retry: false`; see below                                                                |
| `FREE_BUYER_BUSY`                   | 429, `retry-after: 1`                             | The buyer's slots are also used by the owner's own clients                                        |
| `PAID_BUYER_PAYER_LOCKED`           | As the buyer sends it                             | The desktop wallet is locked; the owner must unlock it                                            |
| `PAID_EXECUTION_ENGINE_UNAVAILABLE` | 503                                               | Seller engine failure, released without charge                                                    |
| Every other buyer code              | As the buyer sends it                             | Unchanged                                                                                         |

**Key review.** One uncertain paid request from any remote client puts the key
ledger under review: every key and the owner's own inference pause until the
reservation is reconciled
([buyer-api-keys.md](buyer-api-keys.md#persistence-and-interruption)). Remote
clients see `BUYER_KEY_NEEDS_REVIEW` with `x-should-retry: false` and must stop.
The operator resolves it locally, never through the gateway: in the desktop app
with **Connect agents → Review payments**, or through the buyer's
owner-authenticated reconciliation (`POST /v1/gyblos/reconcile-pool`) and the
procedure in [recovery.md](recovery.md). The gateway documentation states this
before an operator shares a key. The edge itself causes a review only when it
cuts a dispatched request: the request backstop or a forced stop. A client that
disconnects or stalls does not, because of the read-and-discard rule
([T10](#threats-and-decisions)).

**Rejected alternatives.**

- **405 for a method mismatch on a known path.** A 404 confirms nothing about
  which routes exist.
- **A gateway-specific error envelope.** Clients already parse the buyer's
  shapes per route; a second envelope would break their error handling and
  duplicate the buyer's status rules, including the Responses remap.

### 6. Not designed here

- **Shared-secret control routes on the buyer** (`/_antseed/*` style): version 1
  has no privileged edge operation. A later design starts from the local
  operator API in `packages/protocol`.
- **Header-based sub-attribution** (`x-gyblos-client` and the like): one key is
  one client identity. Multi-tenant accounting is exploration work (#865).
- **Key provisioning through the edge:** creating a key needs the operator token
  and the `If-Match` policy binding, neither of which the edge ever sees. Key
  management stays local.

## Request header policy

The edge forwards exactly this set upstream and nothing else:

| Header           | Value                                                              |
| ---------------- | ------------------------------------------------------------------ |
| `host`           | `127.0.0.1:<upstream port>`                                        |
| `authorization`  | `Bearer <key>`, rebuilt from the one accepted credential           |
| `content-type`   | The client's value, on `POST` routes                               |
| `content-length` | The length of the buffered body the edge actually sends, on `POST` |

Everything else is dropped, including: `origin` (refused, see T5), `referer`,
`sec-fetch-*`, `cookie`, `x-api-key` (normalized into `authorization`),
`proxy-authorization`, other credential aliases, hop-by-hop headers,
`transfer-encoding`, every `x-forwarded-*` and `forwarded`, provider headers
(`cf-*`, `cdn-loop`), `if-match`, every `gyblos-*` and `x-gyblos-*` header,
`accept-encoding` and `user-agent`. A test enumerates the exact outgoing set.

Request bodies are forwarded byte for byte. The buyer already refuses owner-only
body fields (`gyblos_seller_choice`, `gyblos_auto`, `gyblos_free_only`,
`gyblos_opening_intent`) on the standard routes, so the edge does not parse
bodies to refuse them.

## Routes

The allowlist is exact: method and path, case-sensitive, with no trailing slash,
no duplicate slashes, no percent-encoding and no path without `/v1`. The query
string is ignored for matching and never forwarded; some clients add one, and no
data-plane route reads it.

| Method | Path                        | Kind                                                |
| ------ | --------------------------- | --------------------------------------------------- |
| `POST` | `/v1/chat/completions`      | Inference                                           |
| `POST` | `/v1/responses`             | Inference                                           |
| `POST` | `/v1/messages`              | Inference                                           |
| `GET`  | `/v1/models`                | Free; still needs a valid key at the buyer          |
| `GET`  | `/v1/key`                   | Self-service usage read; still needs a valid key    |
| `POST` | `/v1/messages/count_tokens` | Free estimate; still needs a valid key at the buyer |

Everything else is `GATEWAY_NOT_FOUND`, without contacting the buyer: every
`/v1/gyblos/*` path, any other method on an allowed path (including `OPTIONS`
and `HEAD`), and every other path. A test keeps this table in sync with the
buyer's data-plane routes (`ROUTES.inference` and `CHAT_ROUTES`).

The gateway also serves its own liveness route, `GET /healthz` (#843), without
contacting the buyer for it. It needs no key, is refused with `Origin` like the
forwarded routes, answers 200 while the upstream is verified and 503 otherwise,
with an empty body, and reveals no version or configuration. It counts toward
the unauthenticated rate but never toward authentication failures.

## Founder sign-off

These items are written as decisions and need explicit founder approval on the
PR that adds this page:

1. **Disclosure texts** in
   [Privacy and data policy](#6-privacy-and-data-policy), including the
   tunnel-provider sentence: a tunnel provider ends the encrypted connection
   before the gateway, so it can see the traffic and the API keys clients send.
2. **Branching and merge strategy** in
   [Part 1, section 5](#5-branching-and-merge-strategy), including per-PR
   founder approval on the integration branch and the criteria for merging to
   `develop`.
3. **Operator-level response fields** (`gyblos_payment.session`,
   `gyblos_payment.transaction`): whether the buyer-side minimization must land
   before the merge to `develop` (recommended) or the disclosure is accepted.
4. **Control defaults** in the [control table](#control-table), which are
   conservative and adjustable only by release. Three carry a cost the founder
   accepts with them: the edge admits three inference requests at once, one
   fewer than the buyer, so the owner always keeps a slot; a remote client
   cannot cancel a dispatched request, because the edge reads it to its end and
   discards it ([T10](#threats-and-decisions)), so a key pays for output nobody
   receives; and the shutdown drain is bounded only by the request backstop
   (about 1,751 s), so a graceful stop can take about 29 minutes in the worst
   case, during which the gateway cannot serve again.

## Consistency with the implementation issues

This page refines these points in the implementation issues; where they differ,
this page decides:

- **#841, #848, probe:** no keyed `GET /v1/models` at startup; the edge holds no
  key. The probe is the unauthenticated 401 expectation alone, repeated every 30
  seconds and before the first request on every new upstream connection, not
  only after a refused connection.
- **#843, upstream:** configured as a loopback port, not a base URL; the edge
  never connects to anything but `127.0.0.1`.
- **#843, gateway home:** the gateway uses `GYBLOS_HOME` with its own gateway
  directory; on a server it runs as its own OS user with its own home
  ([Part 1, section 4](#4-code-placement-and-boundaries)).
- **#843, #846, shutdown drain:** no fixed drain window (#843 cites Antseed's 60
  seconds). Every forwarded request is allowed to finish, bounded by the request
  backstop, because cutting it can put a paid key under review; a second stop
  signal, or an OS stop that ends the process, forces an immediate close. #852
  sets service stop timeouts to at least the backstop where the platform allows
  it.
- **#845, credentials:** duplicates are detected in `request.rawHeaders`,
  because Node keeps only one `authorization` value; the `Bearer` scheme is
  matched without regard to case, as the buyer does.
- **#846, client disconnect:** the edge does not destroy the upstream when the
  client leaves. It reads the upstream to its end and discards it, bounded by
  the buyer's own deadlines and the request backstop, so a disconnect never puts
  the key's ledger under review ([T10](#threats-and-decisions)). The cost is
  that remote clients cannot cancel; resume and replay stay rejected.
- **#846, timeouts:** no edge idle timer on streams. A single total request
  backstop (`PAID_BUYER_HTTP_MS` plus `CHAT_TURN_TIMEOUT_MS` plus 60 seconds,
  about 1,751 s) sits above the buyer's bounds for a queued and dispatched paid
  request, so in a single dispatch the edge does not cut a paid request the
  buyer is still serving; busy failover that restarts the pre-dispatch window
  can exceed it.
- **#846, request bodies:** buffered and size-checked but not parsed or
  validated as JSON; the buyer validates bodies and answers in each route's
  error shape.
- **#844, query strings:** not refused with 400. The edge ignores the query for
  matching and forwards only the canonical path, because some clients add a
  query string (`packages/buyer/src/chat-api.ts`). Paths match exactly, with no
  `/v1` tolerance and no case folding.
- **#845, `Origin`:** refused with 403 `GATEWAY_BROWSER_REFUSED` rather than
  stripped, so the edge keeps the buyer's browser posture. `referer` and
  `sec-fetch-*` are dropped by the allowlist.
- **#848, refused-connection hold:** 30 seconds rather than Antseed's 120, and a
  probe must pass on the new connection before a held request is forwarded.
- **#843, listen address:** version 1 has no flag for a wider bind; exposure is
  the front's job.
- **#847, one edge per buyer:** the gateway lock is per gateway home, so it
  prevents two gateways on one home but not two gateways with different homes in
  front of one buyer. That case is a documented limit: their limits are not
  shared, and the buyer's own admission cap still applies.
- **#847, address limits:** per-address connection caps are transferred to the
  front, because behind it every socket comes from loopback; the edge enforces
  per-address requests in flight instead, and held requests count toward them.
- **#847, limiter failure:** 500 `GATEWAY_INTERNAL` rather than a 503, so
  clients do not retry automatically into a broken limiter; nothing is
  forwarded.
- **#847, key limits:** the key rate counts requests the edge refuses and
  applies only to keys the buyer has accepted; key concurrency applies to every
  well-formed key. A key not yet accepted keeps only an in-flight counter while
  its requests run, and draws on the unauthenticated bucket instead of the
  authenticated address rate.
- **#847, admission:** the edge admits three inference requests at once
  (`FREE_BUYER.maxHttpRequests` − 1) and fails fast with 429 beyond that; no
  queue.
- **#847, identity:** a request with no usable client address goes to one
  unidentified bucket, which is rate-limited but never locked out.
- **#847, limiter tables:** bounded tables with idle expiry and
  least-recently-used eviction; a new identity never falls into a shared
  overflow bucket.

## References

- [Target architecture](target-architecture.md#routing-and-gateways)
- [Buyer API keys](buyer-api-keys.md)
- [Diagnostics](diagnostics.md)
- [Recovery](recovery.md)
- `packages/buyer/src/api-key-caller.ts`, `packages/buyer/src/paid-token.ts`,
  `packages/buyer/src/free-http.ts`, `packages/buyer/src/chat-admission.ts`,
  `packages/buyer/src/chat-errors.ts`, `packages/runtime/src/loopback-host.ts`,
  `packages/config/src/hosts.ts`, `tooling/boundaries/config.ts`
- Antseed gateway (`github.com/AntSeed/antseed`, `apps/cli/src/gateway/`), the
  reference studied for mechanisms and anti-patterns
