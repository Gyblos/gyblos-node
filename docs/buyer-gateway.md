# Buyer gateway

**Status: Decided, pending founder sign-off on the items listed under
[Founder sign-off](#founder-sign-off).** This page is the design gate for the
buyer gateway. Nothing here is implemented until the code and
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
- **A generic LLM gateway (LiteLLM, Bifrost, Kong).** They cannot understand
  uncertain payments: they retry, fail over, cache and log bodies by default,
  each of which breaks payment safety or the privacy posture. Rejected.

### 2. Credential model: pass-through delegated keys

**Decision.** Clients authenticate with ordinary delegated keys created by the
buyer's owner. The edge holds no credential of its own and keeps no credential
store, no key list and no mapping from remote identities to keys. It checks only
the shape of the presented credential and forwards exactly one canonical
`Authorization: Bearer gyb_...` header. The buyer validates the key, meters it
and refuses it when revoked or exhausted.

Rules:

- The edge accepts the credential from `Authorization: Bearer <key>` (OpenAI
  SDKs) or `x-api-key: <key>` (Anthropic SDKs). Exactly one of the two must be
  present. Both present, neither present, an empty value or a scheme other than
  `Bearer` is refused at the edge with `GATEWAY_UNAUTHORIZED`; an ambiguous
  credential is never resolved by picking one.
- The presented value must match `BUYER_API_KEYS.TOKEN_PATTERN` from
  `@gyblos/protocol/buyer-api` (`^gyb_[A-Za-z0-9_-]{43}$`) in full. The edge
  uses that constant, never a second pattern and never a prefix test.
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
- Key creation, revocation and review stay local. They need the operator token
  and an `If-Match` policy binding at `/v1/gyblos/api-keys`, which the edge
  never forwards. Today the desktop app is the supported way to create keys; a
  headless command is tracked in #864.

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
authentication. Before it opens its listener, and again every 30 seconds and
after every reconnection, it sends an unauthenticated probe and requires the
buyer's `401 PAID_BUYER_UNAUTHORIZED` answer; anything else fails closed. The
probe is specified in [Part 3, section 1](#1-upstream-verification-probe).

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
| CLI glue                                                                               | `apps/node/src/buyer-gateway-cli.ts`, `apps/node/src/buyer-tunnel-cli.ts`            | Rule `only-buyer-executables-import-the-buyer-package` (`tooling/boundaries/config.ts`) lets only `apps/node/src/buyer-*.ts` import `@gyblos/buyer`.                                                                           |
| Command names                                                                          | `GATEWAY` (and `TUNNEL`) in `BUYER_COMMANDS`, with `GATEWAY_COMMANDS` beside it      | The buyer package owns the command catalog.                                                                                                                                                                                    |
| Default listen port                                                                    | `PORTS.buyerGateway = 4034` in `packages/config/src/hosts.ts`                        | Ports have one owner. `4034` is unused and follows the buyer ports.                                                                                                                                                            |
| Gateway lock and status file                                                           | A `packages/config/src/home*.ts` file                                                | Those files are the only owners of local paths.                                                                                                                                                                                |
| Desktop host                                                                           | The buyer-owned desktop utility executable (`apps/buyer`), started in a gateway mode | Desktop supervises, never implements; see below.                                                                                                                                                                               |

Rules for the runtime:

- The gateway takes its own process lock, never `buyer-runtime.lock`: it is not
  a buyer. Two gateways cannot share one home.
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

- **`packages/gateway`.** An unmapped package needs a layer-map change in
  `tooling/boundaries/config.ts` with checker tests, and it would still need
  buyer route constants from `packages/buyer`, which a package below the buyer
  may not import. No benefit over `gateway-*.ts` in the buyer package.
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
  `main`), so each PR reports exact-head local `pnpm check` counts and the
  three-reviewer review required by `AGENTS.md`, like a stacked child PR.
- **Keeping in sync with `develop`.** A maintainer merges `develop` into the
  integration branch through a PR with a merge commit, at least once a week and
  always before the final PR. Pushed commits are never rebased or rewritten.
  Conflicts are resolved in that sync PR, which contains nothing else.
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
tunnel, the tunnel provider terminates TLS and can technically see the traffic
too. Gyblos discloses this every time sharing is set up and never implies it
away.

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
> only the seller. With a tunnel provider such as Cloudflare, the provider
> carries the encrypted connection to the gateway and can technically see the
> traffic too.

**CLI**, printed once to standard error when `gyblos buyer gateway start` begins
listening, and included as a field in its `--json` result:

```text
Sharing: requests through this gateway pass through this computer. You can technically read their prompts and responses. Tell the people you give a key to.
```

When a tunnel is in use, the tunnel command adds:

```text
Sharing: the tunnel provider also carries this traffic and can technically see it.
```

**Desktop**, a confirmation shown each time the owner turns sharing on (the
wording is final only after the visual proposal is approved, #858):

> **Share your buyer?**
>
> People with a key you share can use your buyer from anywhere, up to that key's
> limit. Their prompts and responses pass through this computer: you can
> technically read them, and so can the seller that answers. Gyblos does not
> record them. Tell the people you share a key with.

With a tunnel, the dialog adds: _Cloudflare also carries this traffic and can
technically see it._

**For the person receiving a key**, included with the copied Base URL and key
whenever the desktop app or the docs show how to share one:

> This endpoint is run by the person who gave you this key. Your prompts and
> responses pass through their computer and can technically be read by them and
> by the seller that answers.

#### What the gateway records

- **Never:** request or response bodies or any fragment of them, prompts, model
  output, key secrets, the operator token, any credential header value,
  environment values, raw upstream error messages, serialized exceptions, or the
  public URL in routine logs.
- **Bounded metadata only**, through the shared runtime diagnostic envelope with
  gateway-owned code and phase catalogs ([diagnostics.md](diagnostics.md)): the
  canonical route identifier, the status class, the catalog code, coarse timing,
  and a short prefix of the SHA-256 digest of the presented key.
- **Client addresses** live in memory only, for the duration of a rate-limit
  window, and are never written to a log or diagnostic.
- **No persistence of requests.** Version 1 has no gateway database, no request
  table and no stream spill to disk. Diagnostics follow the existing local
  retention and never leave the machine.
- The buyer behind the gateway is unchanged: its receipts, telemetry and
  diagnostics behave as for local clients and carry no prompts.

**Rejected:** opt-in content logging, unbounded default retention, and stream
resume that keeps generating after a disconnect and spills output to disk
(Antseed). Each conflicts with the privacy posture, and stream resume also
conflicts with payment-uncertainty semantics.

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
lifetime limit. The buyer protects itself against browsers and DNS rebinding by
rejecting any `Origin` and any non-loopback `Host`
(`packages/runtime/src/loopback-host.ts`). The edge rewrites `Host` on the
buyer's behalf, so it becomes the enforcement point for everything those guards
protected.

Volumetric denial of service is not designed here. It belongs to the front
(Cloudflare, Caddy and the host's network) and is transferred to it.

### Threats and decisions

| #   | Threat                         | Decision                                    |
| --- | ------------------------------ | ------------------------------------------- |
| T1  | Leaked delegated key           | Mitigate; residual risk accepted            |
| T2  | Unauthenticated internet noise | Mitigate                                    |
| T3  | Resource exhaustion            | Mitigate; volumetric part transferred       |
| T4  | Concurrency starvation         | Mitigate                                    |
| T5  | Browser-originated abuse       | Mitigate: non-browser posture               |
| T6  | Host and header smuggling      | Mitigate                                    |
| T7  | Operator token exposure        | Mitigate                                    |
| T8  | Tunnel-specific exposure       | Mitigate and transfer                       |
| T9  | Response-information leakage   | Accept for edge v1; buyer-side minimization |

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
contacts the buyer. A well-formed unknown key reaches the buyer once and earns a
401; failures count toward a per-address failure limit that blocks the address.
Guessing a 256-bit key is not a practical attack.

**T3. Resource exhaustion without spend.** Oversized bodies are refused from the
declared length and counted during reading. Slow headers, slow bodies and idle
keep-alive connections hit the header, body and keep-alive timeouts. A client
that stops reading a stream is cut after a write stall, which also cancels the
request at the buyer. `GET /v1/models` and `POST /v1/messages/count_tokens` are
free but share the per-key and per-address rate limits (the buyer also caches
model context reads for 30 seconds). A request with a huge `max_tokens` can only
reserve its own key's allowance; the buyer clamps output to the chosen seller
and limits the quote to the key's remaining allowance. Its effect on shared
channel collateral is bounded by the per-key concurrency cap and by the owner's
own per-response limit, which the buyer enforces.

**T4. Concurrency starvation.** The buyer admits at most four active or queued
chats in total (`FREE_BUYER.maxHttpRequests`) and executes one or two at a time.
The edge caps each key at two in-flight inference requests and the whole edge at
four, failing fast with 429 rather than queuing. One key can therefore hold at
most half of the buyer's admission slots. A client that stops reading is cut by
the write-stall timeout, so a slow stream cannot hold a slot indefinitely.

**T5. Browser-originated abuse.** The edge serves non-browser clients only. A
request that carries an `Origin` header is refused with
`GATEWAY_BROWSER_REFUSED`, matching the buyer's own posture; the edge never
sends CORS headers, and `OPTIONS` is not on the allowlist, so every preflight
fails. Because a request must carry `Authorization` or `x-api-key`, a browser
always preflights it, so a malicious page cannot use a victim's key through the
victim's browser. Rejected: a per-key `Origin` allowlist, which would need
per-key configuration at the edge, that is, a credential store.

**T6. Host and header smuggling.** The edge forwards an allowlist of headers,
never a blocklist ([Request header policy](#request-header-policy)). `Host` is
rebuilt as `127.0.0.1:<upstream port>`. Duplicate or ambiguous credentials are
refused, never resolved. Internal headers (`if-match`, `gyblos-*`, `x-gyblos-*`)
and forwarding headers are never forwarded. The query string is never forwarded:
the edge matches the path without it and sends only the canonical path, so
control routes that compare `request.url` exactly
(`packages/buyer/src/desktop-api.ts`) cannot be reached through any query trick,
and they are not on the allowlist in any case.

**T7. Operator token exposure.** Three independent controls: the full-pattern
credential check (an operator token never passes), the route allowlist (no
`/v1/gyblos/*` route is reachable), and the free-mode refusal probe (an upstream
where every caller is the owner is never served). The edge never reads the
buyer's token file. Residual risk: the edge is the internet-facing process; if
it runs as the same operating-system user as the buyer, code execution in the
edge could read the token file from the buyer's home. Server deployments run the
gateway as a separate user with its own home, which the deployment reference
documents (#857).

**T8. Tunnel-specific exposure.** The public URL is not a secret and is not
treated as one: security rests on keys, never on an unguessable name, and quick
tunnel addresses can be enumerated. Quick tunnels (`trycloudflare.com`) are for
trials; persistent sharing uses a named tunnel or Caddy. Provider metadata
headers (`cf-ray`, `cf-ipcountry`, `cf-visitor`, `cdn-loop` and the like) are
never forwarded to the buyer; `cf-connecting-ip` is read only in tunnel mode,
for rate-limit identity. The URL appears only in operator-facing status output,
not in routine logs. The provider's view of plaintext traffic is disclosed
([Disclosure texts](#disclosure-texts)). Volumetric protection is transferred to
the provider.

**T9. Response-information leakage.** Remote key holders see the buyer's
responses, including `gyblos_payment`. Most of its fields describe the holder's
own request; two describe the operator. The decision is in
[Response policy](#4-response-policy): the edge passes responses through
unchanged in version 1, and the buyer stops sending operator-level fields to
delegated callers in a separate buyer-side change.

### Client identity

Rate limits use one of two identities:

- **Key identity:** the SHA-256 digest of the presented key, held in memory. The
  secret itself is never stored; logs carry only a short prefix of the digest.
- **Address identity:** derived by a mode the operator sets when starting the
  gateway, because the edge always sits behind a local front:
  - `forwarded` (default): the last `X-Forwarded-For` hop, which is the address
    the local front saw; when absent, the socket peer. Client-supplied earlier
    hops are ignored.
  - `cloudflare`: `CF-Connecting-IP`, set by the tunnel command automatically. A
    request without it shares the strict unidentified bucket.
  - An unparseable address shares the unidentified bucket. IPv6 addresses are
    grouped by their `/64` prefix.

Forwarding headers are read for identity only and never forwarded upstream.

### Control table

All values are version 1 constants in `packages/buyer/src/constants.ts`, chosen
conservatively; they are tuned by release, not by flags. Where a value repeats a
buyer limit, the edge reuses the buyer's constant rather than a second literal.
Every limiter keeps its state in memory, per process; two gateways do not share
limits.

| Control                        | Mechanism                                                                               | Default                                                                    | Identity   | Failure mode                                                          | Configurable       | Operator sees                   |
| ------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------- | ------------------ | ------------------------------- |
| Listen address                 | Bind loopback only                                                                      | `127.0.0.1:4034`                                                           | n/a        | Startup fails if the port is taken                                    | Port flag only     | Startup code                    |
| Route allowlist                | Exact method and path match                                                             | Five routes (see [Routes](#routes))                                        | n/a        | Anything else is 404, closed                                          | None               | `GATEWAY_NOT_FOUND`             |
| Header size                    | `maxHeaderSize`                                                                         | 16,384 bytes (`FREE_BUYER.headers`)                                        | Connection | 431, connection closed                                                | None               | Diagnostic code                 |
| Header timeout                 | `headersTimeout`                                                                        | 10 s (`FREE_BUYER.headerMs`)                                               | Connection | 408, connection closed                                                | None               | Diagnostic code                 |
| Body timeout                   | `requestTimeout` for receiving the whole request                                        | 60 s                                                                       | Connection | 408 `GATEWAY_REQUEST_TIMEOUT`, never sent upstream                    | None               | Diagnostic code                 |
| Keep-alive timeout             | `keepAliveTimeout`                                                                      | 5 s                                                                        | Connection | Idle connection closed                                                | None               | None                            |
| Body size                      | Declared `content-length` check, then counted while reading; the body is fully buffered | 393,216 bytes (`FREE_EXECUTION.requestBytes`, the buyer's own cap)         | Request    | 413 `GATEWAY_REQUEST_TOO_LARGE`, connection closed, nothing forwarded | None               | Diagnostic code                 |
| Global connections             | `server.maxConnections`                                                                 | 256                                                                        | Edge       | Excess sockets closed at once                                         | None               | Diagnostic code                 |
| Per-address connections        | Socket caps at the front                                                                | Front's setting                                                            | Address    | Transferred: behind a local front every socket comes from loopback    | Front              | Front's logs                    |
| Per-address requests in flight | Counter after headers are parsed                                                        | 8                                                                          | Address    | 429 `GATEWAY_RATE_LIMITED`                                            | None               | Diagnostic code                 |
| Unauthenticated rate           | Token bucket over requests refused before the buyer and buyer 401s                      | 30 per minute, burst 10                                                    | Address    | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                         | None               | Diagnostic code                 |
| Authentication failures        | Count of buyer 401s for well-formed keys                                                | 10 in 10 minutes, then the address is refused for 15 minutes               | Address    | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                         | None               | Diagnostic code                 |
| Authenticated address rate     | Token bucket over requests with a well-formed key                                       | 300 per minute, burst 60                                                   | Address    | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                         | None               | Diagnostic code                 |
| Key rate                       | Token bucket over every allowlisted route, free routes included                         | 120 per minute, burst 30                                                   | Key        | 429 `GATEWAY_RATE_LIMITED` with `retry-after`                         | None               | Diagnostic code with key prefix |
| Key concurrency                | In-flight inference requests                                                            | 2                                                                          | Key        | 429 `GATEWAY_CONCURRENCY_LIMITED`, `retry-after: 1`                   | None               | Diagnostic code with key prefix |
| Edge admission                 | In-flight inference requests, fast fail, no queue                                       | 4 (`FREE_BUYER.maxHttpRequests`)                                           | Edge       | 429 `GATEWAY_BUSY`, `retry-after: 1`                                  | None               | Diagnostic code                 |
| Limiter capacity               | Tracked identities per table                                                            | 10,000; new identities beyond it share the unidentified bucket             | Table      | Closed: overflow gets the strictest limits, never an unlimited pass   | None               | Diagnostic code                 |
| Limiter failure                | Any internal limiter error                                                              | n/a                                                                        | Request    | Closed: 500 `GATEWAY_INTERNAL`, nothing forwarded                     | None               | Diagnostic code                 |
| Upstream connect               | TCP connect to `127.0.0.1:<upstream port>`                                              | 2 s                                                                        | Request    | 503 `GATEWAY_UPSTREAM_UNAVAILABLE`, never sent, no retry              | Upstream port flag | Diagnostic code                 |
| Refused connection hold        | Retry only `ECONNREFUSED`, every 500 ms, then re-probe before forwarding                | Up to 30 s                                                                 | Request    | 503 `GATEWAY_UPSTREAM_UNAVAILABLE`; client disconnect ends the hold   | None               | Diagnostic code                 |
| Upstream response start        | Backstop until upstream response headers                                                | 300 s, longer than the buyer's paid deadline (`PAID_BUYER_HTTP_MS`, 270 s) | Request    | 504 `GATEWAY_UPSTREAM_TIMEOUT`, upstream closed, no retry             | None               | Diagnostic code                 |
| Stream idle                    | Backstop with no upstream byte                                                          | 300 s, longer than the buyer's own idle deadline (180 s)                   | Request    | Both connections closed                                               | None               | Diagnostic code                 |
| Client write stall             | Pending bytes the client has not drained                                                | 60 s                                                                       | Request    | Both connections closed; the buyer sees a disconnect and cancels      | None               | Diagnostic code                 |
| Total duration                 | None; the buyer's deadlines end every request first                                     | None                                                                       | n/a        | n/a                                                                   | None               | n/a                             |
| Shutdown drain                 | Stop accepting, finish in-flight requests, then close                                   | 90 s (`PAID_BUYER.drainMs`)                                                | Edge       | Remaining connections closed, which the buyer treats as disconnects   | None               | Lifecycle code                  |
| Upstream verification          | Unauthenticated probe expecting 401                                                     | At startup, every 30 s, after every reconnection; 2 s timeout              | Upstream   | Closed: 503 `GATEWAY_UPSTREAM_UNVERIFIED` for new requests            | None               | Startup and diagnostic codes    |

Why fast fail and no queue in front of the buyer: the buyer already queues up to
four chats for one or two execution slots, so a deeper queue at the edge adds
memory exposure and latency without throughput. OpenAI and Anthropic SDKs retry
429 after `retry-after` by default, and such a retry is a new request that never
reached the buyer.

Why the edge timeouts are longer than the buyer's: the buyer's own deadline must
always fire first, so the client receives the buyer's coded answer and the key's
accounting stays exact. The edge timeouts are backstops for a buyer that stops
responding.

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
- Every new upstream connection after a refused connection runs a probe before
  any held request is forwarded: a refused connection means the buyer process
  changed, and the new one must prove it demands authentication. This closes the
  window in which a token-less buyer restarts on the same port between periodic
  probes.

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

| Header             | Policy                                                                                        | Why                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Status code        | Pass                                                                                          | Clients depend on it; the buyer sends headers lazily so early failures keep a real status |
| `content-type`     | Pass                                                                                          | Distinguishes JSON from `text/event-stream`                                               |
| `cache-control`    | Pass; edge-originated responses set `no-store`                                                | Streams carry `no-cache`; nothing may be cached by a front                                |
| `x-should-retry`   | Pass                                                                                          | Stops SDK retries after a possible send                                                   |
| `retry-after`      | Pass                                                                                          | Drives correct backoff for busy and cooling answers                                       |
| `www-authenticate` | Pass                                                                                          | Part of the 401 contract                                                                  |
| `content-length`   | Pass for a fixed-length body                                                                  | Framing                                                                                   |
| Hop-by-hop headers | Drop (`connection`, `keep-alive`, `transfer-encoding`, `te`, `trailer`, `upgrade`, `proxy-*`) | The edge frames its own connection                                                        |
| Any other header   | Drop                                                                                          | Allowlist, so a future buyer header is not exposed by accident                            |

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

**Envelope.** An edge refusal on a known inference route uses that route's error
shape, through the same formatter the buyer uses (`chatApi(path).error`): OpenAI
Chat Completions and Responses shape on their routes, Anthropic shape on
`/v1/messages`. A refusal on an unknown route uses the OpenAI shape. Every edge
error carries the catalog code, a message that is the code itself (no free text)
and `gyblos_never_sent`; the OpenAI shape also carries `type: gyblos_error`, as
the buyer's own refusals do.

#### Edge-originated codes

| Code                           | HTTP | `x-should-retry` | `retry-after`         | `gyblos_never_sent` | Meaning                                                                       |
| ------------------------------ | ---- | ---------------- | --------------------- | ------------------- | ----------------------------------------------------------------------------- |
| `GATEWAY_NOT_FOUND`            | 404  | `false`          | none                  | `true`              | Unknown route or method; existence of other routes is not confirmed           |
| `GATEWAY_UNAUTHORIZED`         | 401  | `false`          | none                  | `true`              | Missing, ambiguous or malformed credential; `www-authenticate: Bearer`        |
| `GATEWAY_BROWSER_REFUSED`      | 403  | `false`          | none                  | `true`              | The request carries `Origin`; browsers are not supported                      |
| `GATEWAY_REQUEST_TOO_LARGE`    | 413  | `false`          | none                  | `true`              | Body over the buyer's own cap; connection closed                              |
| `GATEWAY_REQUEST_TIMEOUT`      | 408  | `false`          | none                  | `true`              | The client did not send the whole request in time                             |
| `GATEWAY_RATE_LIMITED`         | 429  | not set          | seconds until a token | `true`              | A per-key or per-address rate limit                                           |
| `GATEWAY_CONCURRENCY_LIMITED`  | 429  | not set          | `1`                   | `true`              | The key already has two inference requests in flight                          |
| `GATEWAY_BUSY`                 | 429  | not set          | `1`                   | `true`              | The edge already has four inference requests in flight                        |
| `GATEWAY_UPSTREAM_UNAVAILABLE` | 503  | not set          | `5`                   | `true`              | The buyer refused connections for the whole hold, or the connection timed out |
| `GATEWAY_UPSTREAM_UNVERIFIED`  | 503  | `false`          | `30`                  | `true`              | The last probe failed; the operator must act                                  |
| `GATEWAY_SHUTTING_DOWN`        | 503  | not set          | `5`                   | `true`              | The gateway is draining                                                       |
| `GATEWAY_UPSTREAM_FAILED`      | 502  | `false`          | none                  | `false`             | The connection failed after the request may have reached the buyer            |
| `GATEWAY_UPSTREAM_TIMEOUT`     | 504  | `false`          | none                  | `false`             | The response-start backstop fired; the request may have reached the buyer     |
| `GATEWAY_INTERNAL`             | 500  | `false`          | none                  | `true`              | An internal edge failure before forwarding                                    |

"Not set" leaves the SDK default, which retries 429 and 503; those requests
never reached the buyer. Every answer that might follow a send sets
`x-should-retry: false`, as the buyer does.

Once the upstream has sent response headers, the status is committed. If the
upstream connection then fails, the edge closes the client connection; it never
writes a synthetic stream event, because it does not track event boundaries.

#### Buyer codes clients will see (passed through)

| Code                                | HTTP                                              | Notes                                                                                             |
| ----------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `PAID_BUYER_UNAUTHORIZED`           | 401                                               | A well-formed key the buyer does not know or has revoked; counts toward the address failure limit |
| `BUYER_KEY_LIMIT_REACHED`           | 400                                               | Nothing was sent                                                                                  |
| `BUYER_KEY_REVOKED`                 | 403                                               | The key was revoked after this request was admitted; nothing was sent                             |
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
before an operator shares a key.

### 6. Not designed here

- **Shared-secret control routes on the buyer** (`/_antseed/*` style): version 1
  has no privileged edge operation. A later design starts from the local
  operator API in `packages/protocol`.
- **Header-based sub-attribution** (`x-gyblos-client` and the like): one key is
  one client identity. Multi-tenant accounting is exploration work (#865).
- **Key provisioning through the edge:** creating a key needs the operator token
  and an `If-Match` policy binding, which the edge never sees. Key management
  stays local (#864).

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
| `POST` | `/v1/messages/count_tokens` | Free estimate; still needs a valid key at the buyer |

Everything else is `GATEWAY_NOT_FOUND`, without contacting the buyer: every
`/v1/gyblos/*` path, any other method on an allowed path (including `OPTIONS`
and `HEAD`), and every other path. A test keeps this table in sync with the
buyer's data-plane routes (`ROUTES.inference` and `CHAT_ROUTES`).

The gateway's own liveness route (`/healthz`, #843) answers without a key,
reveals no version or configuration, and does not count as an authentication
failure.

## Founder sign-off

These items are written as decisions and need explicit founder approval on the
PR that adds this page:

1. **Disclosure texts** in
   [Privacy and data policy](#6-privacy-and-data-policy), including the
   tunnel-provider sentence.
2. **Branching and merge strategy** in
   [section 5](#5-branching-and-merge-strategy), including per-PR founder
   approval on the integration branch and the criteria for merging to `develop`.
3. **Operator-level response fields** (`gyblos_payment.session`,
   `gyblos_payment.transaction`): whether the buyer-side minimization must land
   before the merge to `develop` (recommended) or the disclosure is accepted.
4. **Control defaults** in the [control table](#control-table), which are
   conservative and adjustable only by release.

## Consistency with the implementation issues

This page refines these points in the implementation issues; where they differ,
this page decides:

- **#841, probe:** no keyed `GET /v1/models` at startup; the edge holds no key.
  The probe is the unauthenticated 401 expectation alone, repeated every 30
  seconds and after every reconnection.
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
  per-address requests in flight instead.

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
