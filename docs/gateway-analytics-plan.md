# Gateway analytics implementation and acceptance plan

**Local SDK, private D1 receiver, daily cohorts, developer timings and a private
operator dashboard implemented, including
[consented journeys, economics and weekly alerts](#private-pilot-measurements).
Live collection and rollout pending.** This contributor plan describes three
independent releases. It does not enable tracking, payments or a public API. A
field in source is evidence of a capability only. Verify deployed versions,
consent, collection coverage and actual retention before reporting live figures.
No production data was used to prepare this plan.

For the local Gateway candidate use the
[three integration checks](gateway-free-acceptance.md#beta-22-local-integration).
Keep the existing Gateway and credit histories intact. The
[credit analytics migration](../apps/free-credits/migrations/0004_credit_analytics.sql)
follows the cache-rate migration. Verify
[each deployment history](gateway.md#d1-upgrade-checks) independently before
rollout.

Start with [phase 1](#phase-1-preserve-conversion-evidence). Keep the current
developer console and public Explorer. Build private operator views only after
the underlying events and aggregates reconcile. No PostHog installation, new
inference protocol, payment path or change to a seller is required.

## What to verify first

| Area                                                          | Implemented locally                                                                                                                                                               | Release evidence still required                                                                                                                               |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Conversion](#phase-1-preserve-conversion-evidence)           | Consent and erasure, [website attribution](#landing-attribution-across-repositories), verified facts, activation and retention, and a paged outbox with an optional queue wakeup. | Compare eligible traffic against independent source counts and measure lag under production load.                                                             |
| [Inference](#phase-2-measure-inference-consistently)          | Gateway distributions, a separate [Playground clock](#client-timing-evidence) and [device-only chat summaries](#local-client-summaries).                                          | Verify real providers, interruptions and the cost of long histories. Third-party API clients can measure their own first text with the opt-in client entry.   |
| [Operator dashboard](#phase-3-operate-the-business-dashboard) | Read-only application, ten-account minimum, weekly internal alerts, connection and credit friction, reservation age and amount, disputes, matched claims and source freshness.    | Verify Access and private bindings on an approved deployment. Reconcile balances and seller settlements independently before using the figures for decisions. |

The [local verification section](#local-verification) links each scenario to its
executable evidence.
[Reproduce the integrated checks](#reproduce-the-integrated-checks) with
temporary profiles. Use the [acceptance checklist](#local-acceptance-checklist)
to distinguish fixture results from unresolved checks. Keep the web pilot,
gateway collection, optional inference metrics and dashboard disabled until
separate approval. No remote migrations are part of local validation.

## Data Health and the private paid pilot

The [operator runbook and evidence matrix](analytics-data-health.md) cover four
cross-phase checks. Update its fixtures, measured limits, acceptance rows and
remaining gaps with each change to delivery, preparation, refusal handling or
reconciliation. Keep private evidence outside this repository. An unchecked row
requires independent verification before making the associated claim.

- [x] Compare independently counted committed events, delivery acknowledgements
      and stored facts for the last complete UTC day. Verify lost
      acknowledgements, retries, late events, repeated timestamps, empty history
      after expiry, consent withdrawal, the ten-account threshold and report
      freshness. Reserve both periods before sharing the daily integrity read,
      check that a failed second write rolls both periods back, and verify that
      withdrawing mid-refresh leaves neither period stored.
- [x] [One shared buyer](managed-channel-lab.md#shared-workload-and-signed-settlement)
      serves 100 accounts on a single channel. Verify the 980 successful
      responses, 20 cancelled deliveries with signed usage, 64 retries and zero
      pending balances across ten batches. Count a conversion only when a
      [positive controlled purchase](../tests/analytics-signals.test.ts) matches
      the original hold and approval. A price-zero, promotional or BYOK request
      alone cannot establish a paid customer.
- [x] Exercise the SDK, both migrated SQLite stores and the private queue
      consumer with 100,000 and 1,000,000 synthetic events. Record delivery,
      report preparation and operator latency separately.
- [x] Verify the 10,000,000-event synthetic workload on disk. All 156,250
      batches were acknowledged, and both stores reported matching aggregates.
      At that volume, preparing both views took 242,325 ms at the Gateway and
      54,610 ms at Analytics. Reading the prepared pair took 4 to 24 ms locally.
      See the
      [workload and timing limits](analytics-data-health.md#synthetic-scale).
- [x] Verify the large-window protocol in local Workers with real D1 bindings,
      separate stores and audited private reads at both supported periods.
- [x] Separate account charges in USD micros, incremental approvals in USDC
      atomic units, finalized settlement and recipient transfers. Match the
      exact closed-day capture set before showing any settlement amount. Verify
      the escrow release under the distribution instruction. Compare the same
      day across both trend periods and exclude unrelated channels from that
      day's payout status.
- [x] Distinguish native Gateway captures from direct Iroh traffic and HTTPS
      batches. Require the transient buyer association for managed Iroh. A
      missing association prevents attribution.
- [x] Verify the private single-slot Iroh benchmark with ephemeral signers and
      simulated finalized history. A direct buyer supplies no Gateway account,
      conversion event or operator-visible individual row.
- [ ] Independently confirm live capacity and cash movements with explicit
      authorization. These tests use synthetic traffic and read-only RPC
      doubles.

## Evidence and ownership

Start from the hosted gateway code with the key policy, usage totals, successful
timing and daily cohort corrections. The archive preserves daily external
successes and distinct active owners by signup and activity day through day 89.
The previous 30-day request window remains in effect. These daily buckets cannot
reconstruct distinct weekly users, per-account journeys or already deleted data.
Review [cleanup](../apps/gateway/src/edge/store.ts) and
[the regression fixtures](../tests/gateway-cohorts.test.ts) before extending it.

Gateway filenames below are relative to its source directory. Recheck these
points if a file moved or a new integration already supplies the signal.

| Owner and evidence                                                                                                                            | Reuse                                                                                                                                                  | Remaining gap                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separate landing repository, web source analytics.ts                                                                                          | Consent, approved page views, sanitized referrals, social and download clicks. GA4 initialization checks the configured ID and the gyblos.tech host.   | Private console CTA and attribution implemented in the isolated website branch. Keep off until consent and release review. Count outbound clicks separately from signups.                                 |
| Gateway edge web-login.ts, auth.ts, github.ts and schema.ts                                                                                   | GitHub flow, account and session creation, invite check and web session.                                                                               | Distinguish successful account creation, repeat login and initial dashboard render. Expired sessions disappear. Check every enabled entry path.                                                           |
| Gateway edge manage.ts and connections.ts                                                                                                     | Key policy, permissions, revocation time and current BYOK connections.                                                                                 | Preserve transitions, copy interactions and first successful use. Key creation can roll back after the initial insert. Never infer connection history from the current connection.                        |
| Gateway edge store.ts, inference.ts and usage.ts                                                                                              | Admitted request ID, owner, key or Playground marker, provider, model, outcome, HTTP code, elapsed time, first delta and reported input/output counts. | No complete pre-admission denominator, stream flag or separate text/tool timing in the request row. The catalog knows funding, but a historical provider name alone cannot distinguish all funding modes. |
| Gateway web Overview, Activity, Breakdown and UsageChart                                                                                      | Account totals, reported tokens, success, recent rows, daily and model/key breakdowns with averages.                                                   | Preserve the console. Add coverage and distributions. The recent list and breakdowns are capped at 80, so they cannot supply population statistics.                                                       |
| Gateway edge ledger.ts, holds.ts, recheck.ts and schema.ts                                                                                    | Credit orders, immutable ledger operations, reviews and managed calls with seller, rates, transport, holds and resolution.                             | Build administrative projections. Verify cost semantics separately from seller payouts. Confirm which payment methods are enabled.                                                                        |
| [Free Credits schema](../apps/free-credits/src/schema.ts) and [usage](../apps/free-credits/src/usage.ts)                                      | Grant budget, remaining balance, claim, expiry, reserved maximum and reported actual.                                                                  | Separate promotion consumption and reserved funds. Prove account linkage or show aggregate figures only.                                                                                                  |
| [Collector](metrics-collector.md), [statistics](../apps/metrics-collector/src/stats-shape.ts) and [Explorer](../apps/explorer/lib/latency.ts) | Public receipt coverage, seller and buyer latency, first text, decode speed, route, unserved demand, errors and independent probes.                    | Preserve privacy suppression and separate probes. Node identities can represent shared buyers or multiple keys per person. Never derive registered users or sales from receipts.                          |
| [Telemetry](telemetry.md), [OTel](../packages/telemetry-otel/src/metrics.ts) and [Desktop](../apps/desktop/src/response-metrics.ts)           | Existing observations, optional histogram export and local response measurements.                                                                      | Verify which exporters are actually wired. Preserve independent controls. Benchmark percentiles measure lab runs only.                                                                                    |

The current gateway uses a rolling window of 30 UTC calendar days for requests.
Cleanup also removes old revoked keys and expired sessions. Financial records
have their own lifecycle. Preserve required milestones before this window
closes. Mark incomplete backfills as **first observed since** a date. Do not
call them lifetime firsts.

## Internal SDK

The private TypeScript package
[@gyblos/sdk-analytics](../packages/sdk-analytics/package.json) has no workspace
dependencies. The approved product consumers are the
[offline gateway report](../apps/gateway/scripts/analytics.ts), the
[console](../apps/gateway/src/web/interactions.ts), its
[gateway adapter](../apps/gateway/src/edge/consent.ts) and
[private analytics Worker](../apps/analytics/src/worker.ts). The
[CLI adapter](../apps/node/src/buyer-client-analytics.ts) and
[Desktop adapter](../apps/desktop/src/client-analytics.ts) may import only the
[client timing entry](../packages/sdk-analytics/src/client.ts). The browser
entry exposes intent validation. The root entry adds fact validation, bounded
batch delivery and erasure. Production callers must be registered explicitly in
[boundary rules](../tooling/boundaries/config.ts) with positive and negative
fixtures. Only the console accepts browser intents over HTTP. The analytics
Worker has no public ingestion route.

| Export  | Responsibility                                                                                                                                                                |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root    | One event catalog, version, exact payload type per event, runtime parser, result codes and synthetic fixtures in tests. Reject unknown fields and incompatible versions.      |
| Browser | A small factory with an injected consent check, clock, ID generator and bounded transport. No automatic page capture or import-time listeners.                                |
| Client  | A monotonic span and a bounded local summary. No HTTP transport, identifiers, platform configuration or import-time side effects.                                             |
| Server  | The root entry validates trusted batches and calls the injected sink. Each app derives the principal, outcome and source identity internally. No mutable global user context. |

Example for a future host after consent and boundary review. Supply a fresh
lowercase UUIDv4 per intent, a UTC millisecond clock, and a sender returning a
boolean promise that honors cancellation. An omitted browser configuration
disables tracking. No automatic listeners, storage or background flush are
installed. Call withdraw immediately on consent revocation. It cancels the
current signal and clears the queue. Bytes already received cannot be recalled.

```ts
import { createBrowser, EVENT } from '@gyblos/sdk-analytics/browser';

const ui = createBrowser({
  consent,
  now: Date.now,
  id: () => crypto.randomUUID(),
  send,
});
ui.track(EVENT.LOGIN, { provider: 'github' });
ui.track(EVENT.COPY, { language: 'python' });
ui.track(EVENT.TOPUP, { surface: 'balance' });
await ui.flush();
```

Use the same server path for one fact and a batch. Pass one to 64 facts from a
committed source. Derive the opaque owner from enrollment and use lowercase
UUIDv4 references. Keep the original operation and occurrence time on retry.
Schedule delivery outside inference. The gateway rechecks membership before each
batch. Its durable outbox owns retries. An asynchronous sink can observe the
abort signal. The SDK bounds the wait to three seconds. The receiver enforces
uniqueness even if an acknowledgement is lost.

```ts
import { deliverFacts, EVENT, VERSION } from '@gyblos/sdk-analytics';

const session = {
  version: VERSION,
  name: EVENT.SESSION,
  owner,
  operation,
  time: occurredAt,
};
const accepted = await deliverFacts([session], (body) =>
  writer.submitBatch(body),
);
```

The [catalog](../packages/sdk-analytics/src/constants.ts) separates browser
intents from verified signup, session, visit linkage, key issuance and
revocation, successful API or Playground use, checkout and posted credit.
Financial amounts and inference metrics remain with their owning services. The
gateway verifies session and consent. The private receiver validates the
forwarded origin and assigns receipt time. A valid shape alone cannot establish
authority.

- A UI call returns immediately with a bounded local result such as queued,
  disabled or dropped. This is never proof of delivery. A copy counts only after
  the clipboard operation succeeds. Send the action label only.
- Inject the sender at app composition. The console uses a same-origin Worker
  handler. The Worker validates origin, session when applicable, body size,
  rate, schema and source. Reject attempts to provide an owner, trusted outcome
  or financial fact. A browser cannot submit server events.
- Start with explicit events in the gateway. Reuse the contract in other
  authorized surfaces through public package exports. The landing lives in
  another repo. Use the versioned wire contract and matching fixtures there
  until a distribution mechanism is approved. Never import across checkouts. CLI
  and Desktop keep [optional local summaries](#local-client-summaries) separate
  from existing telemetry. Remote product tracking in those apps would require
  its own decision, disclosure and controls.
- Use a closed envelope with version, event ID, catalog name, source,
  environment, event time, server receipt time, approved properties and optional
  opaque visit reference. Generate the event ID once and keep it across retries.
  Derive an internal account reference on the server. Keep account references
  out of public telemetry. Use a separate stable operation identity to
  deduplicate the same backend fact emitted through multiple paths.
- Keep browser collection disabled by default for independent installations.
  Check consent before generating analytics identifiers, sending or flushing.
  Clear pending optional events on withdrawal. Use a short-lived, single-use
  opaque handoff for consented attribution across origins. Never put analytics
  data into OAuth state, callback URLs or credentials. Without linkage, report
  anonymous visits and authenticated accounts as separate populations.
- Allow only catalog values, bounded integers and generated identifiers. Reject
  raw URLs, query strings, arbitrary model searches, user text, prompts,
  reasoning, answers, tool names or arguments, emails, IPs, raw user agents,
  credentials, key fragments, wallet addresses, signatures and error messages.
  Classify known clients locally and keep an unknown category. Never serialize
  arbitrary event objects into diagnostics.
- Isolate failures. Browser bounds are 20 events or 16 KiB per batch, 100 in
  memory and one retry with the same IDs. Drop on overflow, count losses by
  reason and honor withdrawal. Optional work must never delay the first token,
  change cancellation, trigger inference retries or affect a balance. Schedule
  bounded background writes. Rebuild authoritative facts from the owning store
  when delivery fails. Flag unrecoverable click gaps.
- Add an event by defining its owner, purpose, schema, unit, deduplication key,
  consent, retention and consumers. Add positive and rejection vectors before a
  call site. Deploy readers before writers, maintain a compatibility window and
  reject unsupported versions without breaking the product. Document public
  behavior and privacy in both site languages before enabling it.

### First integration and adoption

1. Use the catalog, browser factory and server batch writer with a disabled sink
   and deterministic memory sink for tests. Export only the public contract. Use
   one generic event-to-properties map derived from runtime schemas. Reject an
   unknown event, a known name with the wrong payload and a trusted event passed
   to the browser factory in compile-time fixtures.
2. Pilot the SDK on the sign-in button and the authoritative session creation
   path. Validate one journey from visitor through registration to first
   external completion. Repeat using the other supported GitHub flow. Instrument
   the common completion boundary once. Never use a page reload or an OAuth
   redirect as proof of login.
3. Connect the console, keys, Playground and provider flows. Use bounded
   projections for existing request, grant and ledger data. Reserve per-call
   product events for missing transitions. If a projection already owns a fact,
   a server notification may wake that projector, never add a second increment.
   Gateway and collector populations must remain separate.
4. Extend the landing contract after consent review. For any future service,
   require a source owner, explicit purpose, fixture and scoped writer. A new
   app should initialize the factory once, supply its own transport, and select
   a catalog event without assembling an envelope by hand.

The console submits UI batches to its own gateway. Only the private service
bindings accept intents, trusted facts and operator reads in the analytics
Worker. Scheduled aggregation uses its separate D1 store. Source Workers own the
projections for sensitive tables. This requires no cross-database transaction,
public ingestion of server facts or generic SQL proxy.

### SDK acceptance before rollout

- [x] [SDK import tests](../tests/sdk-analytics.test.ts) bundle all three public
      entries in memory, execute them in an isolated context and verify that
      importing reads no environment, network, timer, listener, storage or
      identifier APIs under test. Only the server entry includes server
      delivery. Disabled collection never asks for an identifier or a send.
- [x] [Worker fixtures](../tests/analytics-worker.test.ts) send a browser SDK
      fixture to the actual receiver and interleave two sessions on one isolate.
      SDK tests cover version mismatch, replay, clock skew and full buffers.
- [x] [Boundaries](../tooling/boundaries/analytics.test.ts) reject unapproved
      consumers and server imports from the browser. Nested canaries, headers,
      invalid event names and throwing transports are covered by the SDK and
      [gateway journey](../tests/gateway-journey.test.ts) tests.

## Phase 1. Preserve conversion evidence

**Goal.** Reconstruct signup, activation, credit use and paid conversion without
waiting for the admin UI. Start with a Worker endpoint and a separate D1
analytics database. Use Drizzle schema and generated migrations. Keep the
application's ledger as the only balance authority.

### Event contract and integration points

Names outside the version 1 catalog are proposed. A lifecycle milestone is
derived from accepted facts once per account, not independently emitted by the
UI and server.

| Stage          | Client intent                                                                       | Trusted completion or authoritative source                                                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery      | Existing consented page view, `gateway_cta_clicked`, `login_clicked`                | `oauth_started` after challenge issuance. Count distinct visit IDs and separate attempts.                                                                                                |
| Authentication | `dashboard_viewed` on first authenticated render per visit                          | `signup_completed` once on persisted eligible account creation, `login_completed` once per successful new session, `oauth_failed` with bounded reason. Never count session refresh.      |
| Setup          | `model_selected`, `code_example_copied`, `base_url_copied`, `api_key_copied`        | `api_key_created` after policy success, `api_key_revoked` on the first effective transition. Count distinct owners as well as keys.                                                      |
| Usage          | `playground_started`                                                                | Derive admitted, completed, failed, cancelled and interrupted from request state. Separate Playground from external key usage. Record pre-admission refusal class without guessed owner. |
| BYOK           | `provider_connect_started`                                                          | `provider_connected`, `provider_disconnected`, connection failure and first successful external-provider inference. Do not equate saving a connection with usage.                        |
| Welcome        | `welcome_claim_clicked`                                                             | Distinguish a new grant, existing grant returned, refusal, expiry, pending reservation and reported consumption. Count a grant once.                                                     |
| Purchases      | `topup_opened`, `topup_method_selected`, `topup_amount_selected` using amount bands | Order creation, confirmation when independently observable, accredited ledger entry, review and explicit expiry or failure. A pending order is not a failure.                            |

### Consent and delivery

The [browser adapter](../apps/gateway/src/web/interactions.ts) uses
`@gyblos/sdk-analytics/browser`. The
[catalog](../packages/sdk-analytics/src/constants.ts) is authoritative. The
matrix above describes measurement goals. Console interactions use the closed
`console_action` surface or typed login, copy and top-up events. Log successful
clipboard writes only. Event payloads contain no copied value, prompt, username,
URL, query, workspace, credential or precise purchase amount. Browser attempts
are untrusted. A device has to opt in before it can record voluntary activity.
Honor Global Privacy Control for opt-in and browser sends. The account-level
choice persists until withdrawal. An authenticated owner can still inspect and
revoke it while collection is paused. A different browser does not inherit
permission to send clicks. The signed-in checkbox requests account enrollment
with `enabled: true, account: true`. Adding this browser sends `enabled: true`
and the revision of the displayed membership. Verify the same enrollment in the
write and only attach a visit. A missing or replaced membership cannot be
recreated by that button, even if the operator later enables collection.

The [auth hook](../apps/gateway/src/edge/consent.ts) runs after authentication.
An HTTP-only token authorizes a visit. The analytics reference is a different
random UUID. Separate short-lived flow cookies match GitHub web and device
attempts. At sign-in, send `X-Gyblos-Consent-Revision` only for the active
anonymous choice shown by the form. The
[attribution writer](../apps/gateway/src/edge/login-attribution.ts) checks the
visit at start. At completion, the same unlinked visit and a matching, live,
incomplete attempt must still exist. The gateway computes an opaque local
[attempt reference](../apps/gateway/src/edge/consent-reference.ts) with SHA-256
over a domain prefix, the method, the random flow reference and the device
challenge or GitHub state. Neither the challenge nor OAuth state enters the
analytics tables or SDK. A successful start without an active choice clears the
method's flow cookie even if none arrived with the request. The reference still
has to match when responses arrive out of order or an earlier version omitted
that cleanup. Without a match, authentication proceeds without granting consent
or delivering a new visit. A replay cannot complete an attempt twice. A
returning session counts independently. A late opt-in does not manufacture an
earlier signup. Login attribution can be missing if a browser blocks cookies, an
attempt is interrupted, overlapping attempts overwrite a flow cookie or
background writes fail. Count unmatched activity separately. An anonymous visit
is a browser interval, never a distinct developer.

An active browser preference includes a revision derived from its HTTP-only
cookie. Browser event requests echo that revision in
`X-Gyblos-Consent-Revision`. Reject an absent or stale revision on a valid visit
with 409, before forwarding an intent. Discard pending clicks and timing samples
on a change of visit. The revision stays out of event bodies and the analytics
database. An anonymous withdrawal echoes the displayed revision in its JSON
body. [Withdrawal](../apps/gateway/src/edge/withdrawal.ts) rejects a replaced or
missing cookie with a conflict and requires the current owner session if another
tab linked the visit. An authenticated workspace can still withdraw account-wide
after the cookie expires. The console stops recording immediately and prompts a
stale tab to reload on failure.

Apply
[Gateway migration 0009](../apps/gateway/migrations/0009_gateway_analytics.sql)
before the corresponding Worker. The gateway keeps only the account reference
and its latest withdrawal time in `product_withdrawals`. The login batch
discards anonymous choices made at or before that cutoff before any account
link. Capture an authenticated opt-in time before validation and compare it with
the same cutoff in the transaction that enrolls the account and browser. Stale
requests return 409 without adding a cookie or restoring a membership. A
successful erasure delivery cannot undo this protection. The scheduled cleanup
removes the cutoff and expired anonymous visits together after 30 days. Keep the
erasure binding and schedule active while measurement is paused.

The [synchronizer](../apps/gateway/src/edge/product-sync.ts) runs every five
minutes outside inference. It reads committed rows since enrollment, requires a
key policy and a first effective revocation, separates terminal Playground and
API successes, and timestamps completion with start plus measured latency.
Orders and ledger credits are distinct. Require matching order, owner,
operation, proof and cents converted once to micros. A hold, launch of Checkout
or HTTP 200 cannot prove payment or successful streaming. Store one random
operation per source in the gateway. A linked visit uses its analytics UUID.
Read current membership and pending operations before each of up to sixteen
groups of 64 facts per invocation. A withdrawal can overlap one batch already in
flight. Erasure covers that batch and rejects late replays. Retry the same
operations after an outage or lost acknowledgement. Use an independent queue for
up to 16 erasures per tick. The receiver rejects late replays using tombstones
and invalidates affected daily projections. Keep optional data apart from the
operational record.

The default schedule runs every five minutes. Each pass attempts up to 1,024
facts. An optional private queue carries only the fixed wakeup
`analytics-drain-v1`. The consumer reads the durable outbox again, checks
current membership and the allowlist, and schedules one continuation when
necessary. Queue retries are bounded. The next cron can drain pending rows after
a lost wakeup. Use one consumer at a time. Replays use the original UUID,
including after a lost acknowledgement. The inference scanner retains a
ten-minute overlap, keeps the start time and SQLite row position of the next
unseen request together, and sweeps the source window hourly to recover late
updates. The cursor stays in the Gateway. A scan includes both Playground and
external calls. It keeps the first timestamp of the sweep until the last page so
activation signals see the whole range. Inspect queue lag and source expiry
before expanding. The regular pass limits the amount of attempted work. Measure
the actual delivery rate separately. Gateway request cleanup retains today and
the previous 29 UTC dates. Warn when the last completed scan predates the first
retained midnight, even during an outage shorter than 30 full days. A disabled
receiver still needs its erasure binding and maintenance schedule. An expired
linked browser token is invalidated at day 30. Keep a deletion reference through
day 60 plus the five-minute clock allowance. The receiver retains raw rows for
30 days from receipt and keeps daily projections through the 90-day observation
horizon.

Local evidence uses [journey fixtures](../tests/gateway-journey.test.ts),
[GitHub web callbacks](../tests/gateway-web-auth.test.ts),
[browser transport](../tests/gateway-interactions.test.ts) and
[workerd bindings](../tests/analytics-worker.test.ts). These exercise a burst of
65 completions, replay after a lost acknowledgement, withdrawal after cookie
expiry, a paused rollout, blocked browsers, rejected policy insertion, pending
and duplicate confirmations, signed-in selection and expiry. All identities,
provider data and money are synthetic.

### Landing attribution across repositories

The separate website's `web/src/gateway-invite.ts` and
`web/shared/gateway-invite.ts` implement the
[v1 contract](../packages/sdk-analytics/src/landing.ts). The site build flag
`VITE_GYBLOS_GATEWAY_PILOT=1` offers the bilingual console link. Default builds
hide it. Existing denials stay in effect. An old Google-only acceptance does not
enable this pilot. With the new notice, opt-in and no Global Privacy Control,
the link's first visible impression in that page instance checks the website's
anonymous session. Navigation always has a plain console destination and never
waits for analytics. A fast click can therefore lack attribution.

The site Worker accepts only same-origin `POST /api/v1/analytics/gateway` under
the existing session, IP and session rate limits. Each input is at most 512
bytes. Require the site's `GATEWAY_ATTRIBUTION=1` runtime switch and a private
`LANDING_EVENTS` service binding to `LandingEvents` on the analytics Worker. Set
`LANDING_ORIGIN` there to the canonical HTTPS site origin and
`LANDING_ENABLED=1` only on a separately approved rollout. Preserve those
bindings and origins while draining erasures. A paused producer can still
request withdrawal. A
[mixed-batch regression](../tests/analytics-landing.test.ts) failed before the
receiver isolated a paused landing integration. Its optional arrival no longer
drops independent console actions in the same batch. This path uses no Google
reporting API or shared cookies. Leave all switches off for the disabled pilot.

| Message    | Allowed fields in addition to version 1 and a random page UUID named `view`                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`     | Language en/es. Source and referrer independently grouped as search, github, social, ai or none. Campaign launch-en, launch-es, bitacora or none. |
| `click`    | First activation only. A keepalive write may finish after navigation.                                                                             |
| `withdraw` | Forget the in-memory page reference, even if measurement is paused.                                                                               |

The receiver generates a separate single-use UUID on a successful impression,
stores only its digest and returns the code to that page. A click can put it in
`#gyblos-v1=<code>` for up to five minutes after the impression. Never append a
campaign query, account, cookie or view ID. The console strips the fragment at
startup, before rendering or GitHub authorization. Only a valid console opt-in
and a server-owned visit cookie can redeem it through the bounded
`landing_arrived` browser intent. Redemption atomically clears the digest. The
ticket is never a login credential. Neither its value nor its digest goes into
the intent log. Global Privacy Control prevents optional collection. Withdrawal
in a still-open source page requests deletion of that impression. Both local and
cross-tab changes stop measurement immediately. The site waits for an
outstanding withdrawal before its own reload. Only a 401 allows one anonymous
session refresh and one retry, both with measurement disabled. Each request has
a two-second timeout. Closing the tab can still interrupt the sequence. Console
withdrawal also erases linked rows. Unlinked impressions remaining after
navigation expire after 30 days along with other raw evidence.

[First-touch SQL](../apps/analytics/src/acquisition.ts) counts visible page
instances, clicked instances and arrivals with a matching click by the UTC
cutoff. It assigns a linked account to the earliest retained arrival, then
counts subsequent verified sessions, new registrations, keys and external
successes in order by that cutoff. Visits are not unique people. Later visits
can increase reach without reassigning the customer. Only groups of ten distinct
linked owners appear. A later stage under ten is withheld. A recent group has
less follow-up time. Use mature cohorts for conversion targets. Website labels
are self-reported, unsuitable for pricing or payout attribution.

### Private D1 receiver

[Worker configuration](../apps/analytics/wrangler.jsonc) ships with collection
disabled, an unassigned local D1 identifier, no routes, no workers.dev or
preview URLs, and logs and traces disabled. The default fetch handler always
returns an empty 404. The [named entrypoints](../apps/analytics/src/worker.ts)
are private. Only the operator binding can read aggregate reports. No binding
offers a generic database or export API. Keep all four bindings out of the
browser. Local validation provisions no remote account, route or database.

Use one dedicated database per environment and gateway deployment. The named
entrypoint identifies the source. Do not share this database across issuers or
tenants. Each binding grants its methods to the service that holds it. The
allowed origin is a consistency check, never proof of identity. Grant the
following capabilities separately and only to approved server code.

| Named service binding | RPC contract                                             | Required caller behavior                                                                                                                                                               |
| --------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LandingEvents`       | `record(body, origin, consent)`                          | The public site Worker validates a consented invitation view or click and handles withdrawal. A new view returns a one-use code. Subsequent clicks or erasures return a boolean.       |
| `BrowserEvents`       | `submit(body, origin, consent, visit?)`                  | The gateway bounds same-origin JSON, checks session and workspace eligibility and derives consent and visit from local state. Only eligible signed-in clients can submit timings.      |
| `ServerFacts`         | `submit(body)`, `submitBatch(body)`, `forget(reference)` | The gateway constructs committed facts with a pseudonymous owner and stable operation UUID. Keep erasure available when collection stops. Never proxy browser bodies to this binding.  |
| `OperatorReports`     | `read(operator, days?)`                                  | The dashboard authenticates the operator and sends a reader alias. Only complete windows of 7 or 14 days are supported. An unavailable or denied result must not be displayed as zero. |

An accepted fact or ordinary browser intent can be a committed insert or
identical replay. A failure can indicate a denied, throttled, invalid,
conflicting or uncertain write. Keep IDs and occurrence times stable on retries.
Never retry the underlying login, key, credit or inference operation. Single-use
landing codes follow their own
[lifecycle](#landing-attribution-across-repositories). Host-side timeouts and
failures must stay outside the primary path. The
[SDK](../packages/sdk-analytics/src/index.ts) bounds caller waiting. An aborted
wait cannot retract a committed RPC.

- Local test bindings set `ANALYTICS_ENABLED` to the exact string `1`. Browser
  events additionally require the exact canonical HTTPS origin in
  `ANALYTICS_ORIGIN` and boolean consent. Unknown or absent values fail closed.
  A shared limiter uses separate gateway browser and server keys. A missing or
  failing limiter denies writes. The 300 calls per minute configuration limits
  each stream locally. The [gateway](../apps/gateway/src/edge/consent.ts) limits
  consent and event writes per connecting IP and caps the event body at 16 KiB
  before forwarding.
- The [schema](../apps/analytics/src/schema.ts) stores only projected fields.
  Browser batches use the SDK limit of 20 items, 16 KiB and five-minute skew.
  Rows contain a lowercase UUIDv4, version, name, permitted dimension and
  occurrence and receipt timestamps. There is no arbitrary payload or owner.
  Trusted facts accept one JSON string up to 1 KiB or a batch of up to 64 facts
  and 16 KiB. Times can be at most five minutes ahead and must be less than 30
  days old. Raw credentials, prompts, headers, financial values, IPs and
  provider account IDs have no columns.
- Event ID identifies a browser observation. Fact name and operation identify a
  trusted transition. The partial unique index allows one retained signup per
  owner. An identical browser retry leaves the stored row unchanged. An
  identical trusted fact retry increments only its replay counter. Both retain
  the original receipt timestamp. When an ID is reused with different fields,
  the conditional upsert violates a required column deliberately. D1 rolls the
  whole transaction back, including earlier rows in that batch. No exception
  text is sent to callers.
- Every five minutes cleanup removes records received at least 30 days ago,
  including while collection is disabled. Each run processes at most 20 pages of
  2,000 rows per table. This covers the 34,723 rows per five minutes needed for
  a uniform ten-million-event day, subject to database capacity. Larger backlogs
  roll forward. Monitor expiry separately from delivery. Persistent milestones
  and longer-term daily activity must be projected before expiry. No operational
  gateway or Free Credits data is removed.

### Persistent acquisition cohorts

The [projector](../apps/analytics/src/projections.ts) runs only inside the
analytics Worker. No new read endpoint or direct access to gateway databases is
required. Apply the [numbered migrations](../apps/analytics/migrations/) in
sequence before updating a local writer. No remote changes are implied.

| Trusted SDK signal | Authority and occurrence time                                                                                | Persistent change                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `EVENT.SIGNUP`     | Persisted eligible account creation. Use the account creation instant.                                       | Register one pseudonymous account and enqueue its UTC signup day. Recover up to two qualifying credits that arrived before the signup. |
| `EVENT.EXTERNAL`   | Terminal successful external API inference. Use completion time in both the persistent and offline reports.  | Merge the earliest and latest successful timestamps per account and UTC day.                                                           |
| `EVENT.CREDIT`     | Confirmed credit in the authoritative ledger. Use posting time and a stable opaque operation UUID per order. | Keep the two earliest distinct qualifying orders, ordered by timestamp then UUID, within the first 60 days from signup.                |

The SDK encodes the name, version, opaque account and operation IDs, and UTC
milliseconds. The trusted producer must exclude staff and probes, Playground,
HTTP-only success, cancellations and interrupted streams. A checkout, hold,
grant or seller payment cannot establish a credited order. The receiver
validates shape and binding scope. It cannot independently verify source truth.
The gateway outbox and scheduled producer are connected in the local pilot.
Deploy readers before enabling any producer. Verify source reconciliation and
coverage independently in each environment. At the current limiter, forwarding
every inference is unsuitable for a high-volume gateway. A source projection can
use the first and last successful request per account and UTC day with stable
operation IDs.

A fact and its projection share a D1 batch. Retrying a committed write after a
lost acknowledgement does not increment totals. An error before commit rolls
back both. Pre-signup credits wait in raw history. The signup projection reads
that indexed history, ignores orders before creation and never copies monetary
amounts. The
[data-only upgrade](../apps/analytics/migrations/0002_retained_signups.sql)
marks retained old signups as incomplete. Their signup count is visible, but
their windows do not enter denominators because earlier collectors did not
observe usage or purchase events. Previously deleted signups cannot be inferred.
The coverage flag identifies this migration gap only. It cannot detect future
source outages or establish that delivery was complete.

#### Reading the daily projections

`analytics_cohorts` stores the version, UTC signup day, exclusive cutoff
(`through`), signup and incomplete counts, numerators and denominators.
`analytics_cohort_rates` derives fractions from these integers. It returns NULL
for no eligible accounts, zero for a measured zero and never rounds the stored
counts. Join on signup day, cutoff and version. For a multi-day rate, divide the
sum of converted counts by the sum of eligible counts. Never average cohort
percentages. Do not combine different definitions or treat stale cutoffs as
current. The following query is for a private synthetic database.

```sql
SELECT signup_day, through, version, signups, incomplete,
       activated, activation_eligible, activation_7d,
       retention_d1, retention_d7, retention_d30,
       paid, paid_eligible, paid_30d, repeated, repeat_eligible, repeat_30d
FROM analytics_cohorts JOIN analytics_cohort_rates
USING (signup_day, through, version)
ORDER BY signup_day DESC LIMIT 30;
```

- Activation counts accounts with at least one external success from signup
  inclusive to seven elapsed days exclusive. A day crossing midnight is
  independent of elapsed time. A pre-signup call does not qualify.
- Retention D1, D7 and D30 uses the exact UTC date following the signup date by
  that offset. Only a complete target day is eligible. Consecutive calls on one
  day count once. This denominator is covered signups, not only activations.
- Paid conversion requires a first posted order within 30 elapsed days of
  signup. Repeat conversion uses those first-time payers with a complete 30-day
  window after the first credit. A second distinct order in that half-open
  window qualifies even when both timestamps match. An order at the exact end of
  either window is excluded.
- The scheduled job runs every five minutes and processes up to four due signup
  days per invocation, oldest deadline first. The current UTC day is excluded.
  The replacement and the queue advance commit together. Late facts normally
  appear at the next daily refresh. A backlog can delay them. This is a bound on
  partitions, not on the number of accounts within one partition. Measure large
  cohorts before enabling traffic.
- The last refresh fixes the cutoff at signup midnight plus 90 days. The
  identity-free counts survive subsequent cleanup. From day 91 onward a
  withdrawal still erases any remaining individual data. It can invalidate an
  older partition only if its refresh is still pending. Rebuilding a finalized
  day from one remaining page would destroy historical counts. The raw 30-day
  receipt expiry continues independently. Account and activity rows and credited
  references are pruned by event date after the 90-day horizon, in bounded
  pages. Pending partitions hold back linked cleanup until a successful refresh.
  Failed jobs require monitoring for overdue rows. Aggregate deletion policy,
  suppression of small groups, account erasure and missing-feed detection remain
  launch prerequisites.

### Storage and counting rules

The first migration covers raw intents and trusted transitions. Later migrations
add daily acquisition cohorts, activity summaries, read audits and attribution.
The source adapters reconcile synthetic balances and compare recognized credits
with orders. Operators still need to compare the deployed services against
independent billing and settlement records.

| Projection          | Unique identity                                                       | Update policy                                                                      |
| ------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Optional events     | Source, environment, event ID                                         | Insert once, expire by policy. No generic payload blob.                            |
| Milestones          | Account reference, milestone kind                                     | Earliest verified timestamp, evidence source and history completeness.             |
| Account activity    | UTC date, account reference                                           | Rebuild daily flags and distinct usage counts from authoritative facts.            |
| Daily totals        | UTC date, source, metric, bounded dimension tuple, definition version | Replace recomputed partition. Distinct users across days require account activity. |
| Projection progress | Source and partition                                                  | Last safe watermark, last reconciliation and gap indicator.                        |

- Keep a deduplicated optional event table, a unique account/milestone table,
  daily account activity keyed by UTC date and account, and aggregate daily
  counts by bounded dimension. Index event time and milestone date. Avoid
  high-cardinality user-by-model-by-key cross products. Derive cohorts from
  these tables before materializing more tables.
- Project from each owner's authenticated read interface or export. Apps cannot
  import one another. Use bounded pages, a source-specific cursor, overlap for
  late updates and idempotent upserts. Revisit running requests and unresolved
  orders until terminal. Recompute affected day partitions instead of
  incrementing on replay. Persist a cursor only after the write. Reconcile
  before source cleanup and flag any gap beyond available history.
- Local pilot retention is 30 days for optional raw events and 90 days for daily
  account activity. Define a deletion schedule for milestones, account
  unlinking, suppression and aggregate retention before launch. Do not extend
  financial or operational retention as a side effect. Exclude staff, test
  tenants, bots and probes using trusted classification. Show unknown coverage.

### Acceptance

- [x] A synthetic visit clicks login twice, completes OAuth once and returns
      later. Expect one visitor, two clicks, one signup and two successful
      sessions. Denial, invalid callback, failed invite and refresh do not add
      conversions.
- [x] Fail key policy insertion, then create and revoke a valid key twice.
      Expect one creation and one effective revocation. A Playground response, a
      failed key request and a successful external call produce one activated
      developer and one first successful external use.
- [x] [Projection tests](../tests/analytics-projections.test.ts) reorder facts,
      cover UTC boundaries and retry after rollback or lost acknowledgement.
      Counts stay stable and the earliest qualifying order wins. The gateway
      exports a success only after the source reaches a successful outcome.

- [x] Synthetic secret canaries, oversized batches, forged principals and
      unknown versions are rejected. Denied consent produces no optional events.
      A failing sink or full buffer leaves the original response and ledger
      intact.
- [x] Verify retained daily counts and missing-history markers after source
      expiry. The [gateway journey](../tests/gateway-journey.test.ts) and
      [private Worker](../tests/analytics-worker.test.ts) fixtures exercise
      withdrawal, cleared links and rejected delayed intent and fact delivery
      within the erasure window.

## Phase 2. Measure inference consistently

**Goal.** Extend the existing developer dashboard with comparable latency
distributions, outcomes and measurement coverage. Keep old averages labeled.
Never claim that network observations, Worker measurements and the user's device
share a clock.

| Measurement                  | Start and end                                                                                                                     | Historical availability                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Seller first token and total | Seller receipt clock                                                                                                              | Collector p50/p95 bucket upper bounds. Preserve free and paid sides.                                                    |
| Buyer first token            | Buyer observation associated with a receipt                                                                                       | Collector histograms where the observation exists.                                                                      |
| Buyer first text             | Buyer HTTP entry through seller selection, quote, opening, chain reads and dispatch to first answer text                          | Available for qualifying streaming observations. Distinct from seller time and from external SDK latency.               |
| Gateway legacy first delta   | After route selection to the first recognized content, reasoning or tool delta                                                    | Nullable per stream. Legacy averages filter for successful requests. Preserve its original meaning.                     |
| Gateway legacy total         | Same post-route start until request finalization                                                                                  | Includes terminal processing. Missing finalization may leave gaps.                                                      |
| New gateway times            | Worker HTTP entry to first eligible output delta, first answer text, first reasoning delta, first tool delta and terminal outcome | New versioned fields. Keep all absent measurements null. Never inspect or retain content beyond existing parsing.       |
| Client-visible first text    | External client send to first text delivered to application code                                                                  | Opt-in Playground client delivery and local CLI and Desktop summaries. External clients need their own instrumentation. |

### Implementation sequence

1. Start a monotonic timer at HTTP ingress. Keep UTC timestamps for grouping.
   Use one local clock for each duration. Record observation point, timing
   version, stream flag, route class, funding class and bounded refusal reason.
   Keep pre-admission rejects separate from admitted attempts. Never attach an
   invalid key to a guessed account. Count models-list calls separately.
2. Extend the existing stream parser and completion path. Exclude empty,
   role-only, keepalive and usage frames. Distinguish nonempty content,
   reasoning and tool deltas. Use the terminal outcome, not HTTP 200 alone.
   Non-streaming requests have total latency and no fabricated first token.
   Handle disconnect, interruption after first text, payment review and late
   completion separately. Report missing finalization.
3. Compute p50, p90, p95 and p99 on known successful stream samples by metric
   version. Use nearest rank `ceil(p × n)` on sorted individual values for
   bounded windows. Publish sample count, eligible count and coverage. Display
   missing as unavailable. Track cancellation before first output and failed or
   interrupted timing separately. Low sample tails require a warning.
4. For larger windows, aggregate fixed histograms by UTC hour and then day.
   Merge matching buckets before computing percentiles. Never average hourly
   percentiles. Retain bounds and overflow count. Existing collector upper
   bounds run from 100 to 60,000 ms. A p95 in the 1,000–2,000 ms bucket is
   displayed as at most 2,000 ms. Expose overflow explicitly. Derive p90/p99
   from retained counts where available. Finer bins require new samples or
   retained raw observations. Keep the public API unchanged unless separately
   approved. Reuse the calculation contract and vectors without app imports.
5. Segment by model, provider, funding, client class, transport and key where
   known and authorized. Preserve per-owner access. Do not assume that an
   external-provider key implies a local credit debit. Keep unknown counts
   distinct from zero. Add cached and reasoning counts only when supplied and
   validated. Document whether they are subsets of another token count.
6. Preserve existing seller decode speed and engine generation speed as separate
   series. Decode rate requires at least two output tokens and positive time
   after the first token. A reasoning or tool delta alone cannot anchor a text
   decode rate. Do not estimate queue, signing, channel open or journal time by
   subtracting percentiles. Instrument each phase locally only if the owner can
   provide a reliable aggregate.

### Acceptance

- [x] For the ordered samples 1 through 100 ms expect 50, 90, 95 and 99 ms. Test
      empty, one sample, duplicates, zero, exact boundaries, overflow and
      unequal hourly sample counts. Compare merged counts with a raw reference.
- [x] Inject deterministic fragments at 20 ms for role, 60 ms for reasoning, 90
      ms for a tool and 150 ms for text. Expect first output at 60 ms and first
      text at 150 ms. Split frames across chunks. A usage trailer must not reset
      the clock. Repeat with a tool-only stream and a non-streaming reply.
- [x] Cancel before text, cancel after text, send an error after HTTP 200 and
      force a finalization write failure. No false successes or zero-filled
      latencies. Verify coverage and the incomplete-data indicator.
- [x] Use two tenants with identical model labels. Check ownership, Playground
      separation, revoked keys, timezone boundaries and the difference between a
      summary over all rows and a truncated activity list.
- [x] [Compare local timing collection](#phase-2-local-evidence-and-rollout-limits)
      off and on with the same requests, concurrency and deadlines. Record
      latency, throughput, CPU, SQL statements, dropped events and errors.
- [ ] Agree on a rollout budget and repeat on deployed Workers with billed D1
      rows. Reject a build if sink failure changes output, cancellation,
      reservation, approval or settlement behavior.

## Phase 3. Operate the business dashboard

**Goal.** A private operator application using the existing React, shadcn,
Hugeicons and chart patterns. Keep account usage in the developer console and
public aggregates in Explorer. Serve authenticated, read-only, scoped queries.
Authorize each server request with a separate operator role, deny by default and
audit privileged access. An ordinary valid GitHub login is insufficient. Never
grant an analytics reader credential access or a payment action.

### KPI contract

Use UTC half-open intervals and exact distinct accounts for people metrics.
Count attempts separately. Display numerator, denominator, period, source,
freshness and missing coverage. Proposed windows below are product choices to
confirm before launch. Show unavailable for disabled features, missing sources,
immature cohorts or zero denominators.

| View          | Definition and action                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquisition   | Distinct consented visits with a CTA click / eligible visits. Successful logins / started OAuth attempts linked by a one-time flow reference. Report unmatched traffic. Keep first-touch source separate from later sessions.                         |
| Activation    | New accounts with a successful external inference within seven days / new accounts with a full seven-day observation window. Show Playground, direct API and BYOK paths separately. Do not require a Playground visit.                                |
| Time to value | First successful completion minus signup, separately for Playground and external API. Report median, p95 and share still unactivated. Prior usage before signup or missing timestamps invalidate that interval.                                       |
| Keys          | Owners creating, using, successfully using and revoking keys. Count active keys and distinct owners separately. Measure seven-day non-use among keys old enough to qualify. A denied request does not prove valid use.                                |
| Retention     | Daily, trailing seven-day and trailing 30-day distinct external API users. D1/D7/D30 retention uses a successful external call on the exact UTC day after signup. Show activated cohorts separately.                                                  |
| Core usage    | Distinct accounts with successful external calls on at least two different UTC days over the last seven complete days. Compare with confirmed paid Network consumption for the same dates.                                                            |
| BYOK          | First BYOK users who subsequently complete a Network request within 30 days / eligible first BYOK users. Show BYOK-only, mixed and Network-only accounts. Compute Network share by successful requests and separately by known tokens, with coverage. |
| Conversion    | First accredited top-up within 30 days of signup, second distinct accredited order within 30 days of the first and time from exhaustion to payment. Include people who purchased before exhausting welcome credit.                                    |
| Reliability   | Outcome rates by admitted request. Show pre-admission refusals, cancellations, missing terminal states, time to first text, blocked holds, unresolved amount and age. Compare latency bands with retention as association only.                       |
| Supply        | Collector demand, refusals, seller reliability, model availability and routes. Separate active probes, public network observations and gateway requests. Do not sum observations of the same inference across systems.                                |

### Financial reconciliation

- Use integer USD micros for reporting credit balances. Convert order cents
  exactly once. Keep chain atomic units, assets and seller obligations separate.
  Do not sum cumulative channel authorizations or treat a deposit as an expense.
  Report margin only when matched cost and consumption data are independently
  available.
- Read each account's latest ledger sequence at the reporting cutoff. Sum
  available and held separately. Count distinct credited order references and
  distinct owners. Separate order starts, confirmed payments, ledger credits,
  captures, releases, disputes and manual reviews. A hold is not consumption. Do
  not derive spend from HTTP status or total top-ups. Deduplicate managed costs
  against the corresponding capture. An uncertain payment remains held under
  [seller-scoped uncertainty](adr/0050-payment-in-doubt-blocks-one-seller.md).
- Free Credits reduces remaining balance by the reserved maximum, then restores
  the unused part on report. Sum reported actuals, pending maxima and remaining
  separately. Distinguish expired and spendable balances. Never infer grant
  consumption from budget minus remaining while reservations are open.
- Do not join a grant to a gateway account by a shared node key. Require an
  authorized owner-level mapping or report unlinked population totals. Never
  expose raw GitHub IDs or identities through the public collector.

### Acceptance

- [x] With ten eligible signups, six external activations and three first
      accredited top-ups, expect 60% activation and 30% signup-to-paid. Add an
      immature cohort and a Playground-only account. Verify denominator rules,
      overlapping routes, UTC midnight and exact-day retention.
- [x] Credit 1,000 cents once, replay confirmation, hold 2,000,000 micros and
      capture 1,250,000. Expect 8,750,000 available and zero held. A second hold
      of 500,000 under review leaves 8,250,000 available and 500,000 held. Full
      release restores 8,750,000. Expect one credited order and one paying
      owner.
- [x] On a synthetic 5,000,000-micro grant reserve 500,000 and report 200,000.
      Check the intermediate 4,500,000 remaining with zero reported spend and
      final 4,800,000 remaining. Replay, expiry and concurrent reservations must
      not inflate spend or paying-user counts.
- [x] [Shared buyer fixtures](../tests/analytics-grants.test.ts) keep verified
      developers distinct without using public receipts to assign accounts.
      [Operator tests](../tests/analytics-admin.test.ts) cover denied access,
      suppression, stale balances with timestamps and missing sources.
- [x] Exercise keyboard traversal, narrow and wide tables, filters, empty,
      partial and disabled states locally. Server-rendered views use browser
      navigation during loading. Compare displayed totals with the fixtures
      below.
- [ ] Confirm deployment isolation and reconcile against independent live
      statements before using the figures for business decisions.

## Delivery and evidence log

Update this table with each behavioral change. Keep live acceptance boxes open
until their complete assertions pass. Repeat focused checks on the exact tree
being reviewed.

| Phase | Verified locally                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Still required                                                                                                                                       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | [SDK fixtures](../tests/sdk-analytics.test.ts) exercise disabled consent, withdrawal during delivery, retry identity, overflow, invalid envelopes, canaries, request isolation and timeout. [Boundary test](../tooling/boundaries/analytics.test.ts) checks allowed and prohibited imports. [Receiver tests](../tests/analytics-receiver.test.ts) and [workerd tests](../tests/analytics-worker.test.ts) cover private RPC and D1. [Consent checks](../tests/analytics-consent.test.ts) cover account switches. [Cutoff checks](../tests/analytics-consent-cutoff.test.ts) cover pending login, delayed opt-in and cutoff expiry. [Browser checks](../tests/lab/gateway-privacy.test.ts) cover cross-tab invalidation and late replies. | Gateway bindings and opt-in verified locally. Confirm live coverage and privacy review.                                                              |
| 2     | [Inference tests](../tests/gateway-performance.test.ts) cover ingestion, segmentation, failure isolation and histograms. [Report fixtures](../tests/gateway-analytics.test.ts) feed 1–100 ms and assert exact p50/p90/p95/p99, missing and zero values, interrupted streams, non-streaming exclusion and impossible timing rejection.                                                                                                                                                                                                                                                                                                                                                                                                   | Approve overhead budget and validate on Workers before rollout. See the local evidence below.                                                        |
| 3     | The same report fixtures reconcile ten mature signups, six external activations, three payers, immature accounts and an excluded Playground user. One 10,000,000 micro credit, capture of 1,250,000 and pending hold of 500,000 leave 8,250,000 available. Release restores 8,750,000. [Grant checks](../tests/analytics-grants.test.ts) keep both reports consistent. [Cleanup checks](../tests/analytics-cohort-cleanup.test.ts) preserve 2,011 final signups while erasing personal records.                                                                                                                                                                                                                                         | Private operator views and source projections verified locally below. Validate live coverage, source reconciliation, scale and roles before release. |

### Phase 3 private operator dashboard

[Gyblos Analytics](../apps/analytics-admin/src/worker.ts) serves a single
server-rendered page at the configured HTTPS origin. It has no client scripts,
download endpoint, raw row drill-down, database credentials or billing actions.
The scope is one deployment. Separate deployments must use separate Access
audiences, reader mappings and service bindings. A reader sees the population of
that deployment. Do not use this role for customer or tenant-specific access.

**Configuration for a later approved rollout**

1. Compare the deployed history with the
   [supported prefixes](gateway.md#d1-upgrade-checks). Stop on any divergence.
   Apply only the missing Analytics migrations in order through
   [prepared reports](../apps/analytics/migrations/0008_prepared_reports.sql)
   before updating the Analytics Worker. Delivery checks require
   [replay counts](../apps/analytics/migrations/0007_fact_replays.sql). The
   [source runbook](gateway.md#private-reporting-options) covers the independent
   gateway and Free Credits migrations. Keep its scheduled cleanup running. Each
   read records an opaque operator alias and time in the same batch as the
   product queries. Remove records after 30 days even if collection is paused.
   Failed or denied authentication does not write to D1. Use Access audit
   records for access policy denials.
2. Keep the dashboard's workers.dev endpoint, previews, logs and routes off.
   Protect its eventual hostname with Cloudflare Access before assigning any
   route. Set `ADMIN_ORIGIN` to the exact HTTPS origin without a trailing slash,
   `ACCESS_ISSUER` to the team HTTPS origin, and `ACCESS_AUDIENCE` to the
   application audience. Store `ADMIN_READERS` as a secret JSON object mapping
   each approved Access subject to a unique alias such as `reader-01`. Never
   reuse a subject mapping across teams. Remove it to revoke dashboard access.
   The Worker checks the Access application assertion against rotating public
   keys, issuer, audience, subject and expiration. See
   [Cloudflare validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).
3. Bind only the named read entrypoints in
   [the admin configuration](../apps/analytics-admin/wrangler.jsonc). Verify the
   exact environment of all three services, especially Free Credits. The named
   services trust their binding. Restrict binding administration to operators.
   Do not bind the default fetch handler, browser or server writer entrypoints
   to the reader. Enable `REPORTS_ENABLED=1` separately on each approved source.
   Product reports also require `ANALYTICS_ENABLED=1`, subject to the consent
   and collection checks in phase 1. Enable `ADMIN_ENABLED=1` last. Unset it
   first to roll back.
4. Verify anonymous, unlisted and expired access returns 404. Only GET of the
   root is supported. Optional query parameters are `days=7|14` and
   `provider=all|gyblos|managed|openrouter|openai|anthropic`. Reject other
   parameters, repeats and unknown values before any report reads. A missing
   audit store, disabled product source or malformed product report returns 503.
   Additional source failures hide their own section. The read deadline is five
   seconds after authorization. Verify that cache policy is private and
   no-store.

**Local pilot rehearsal**

The [admin configuration](../apps/analytics-admin/wrangler.jsonc) contains an
explicitly selected `pilot` environment for `analytics.gyblos.com`. It leaves
`ADMIN_ENABLED=0`. The default environment has no routes. Do not deploy the
pilot or edit DNS until Access, reader mapping and service identities have been
reviewed and the founder approves. The three source names are examples for a
single environment. Map them to that environment's exact Worker names before
enabling any reads. Never copy a gateway secret, database ID or payment
credential into the dashboard.

1. Apply the generated migrations to local test databases. Execute the
   [four-Worker rehearsal](../tests/analytics-pilot.test.ts) with
   `node --import tsx --test tests/analytics-pilot.test.ts`. It bundles the
   actual Worker entry points, checks the named service graph, intercepts the
   key service with a temporary key, rejects all other outbound calls, submits
   an opted-in visit, reads three isolated D1 sources under a signed operator
   assertion, checks the audit record and runs a scheduled withdrawal.
2. Run
   `pnpm --filter @gyblos/analytics-admin exec wrangler deploy --env pilot --dry-run`
   with a temporary output directory and telemetry disabled. Check the custom
   origin, the three named read-only bindings and the disabled admin flag. A dry
   run cannot confirm DNS, Cloudflare Access policy or live traffic.
3. Use the [window tests](../tests/analytics-windows.test.ts) for rolling
   comparisons and the [gateway generator test](../tests/gateway-init.test.ts)
   to verify that both rate limiters remain independent. The selected window
   affects product activity, daily series, sign-in attempts and provider
   traffic. The prior comparison uses the immediately preceding equal-length
   interval. Both intervals fit in the raw retention horizon. The provider
   filter only narrows the already suppressed provider table. Recurrence always
   compares two seven-day windows. Lifetime balances use their own snapshot
   time. UTC days without enough observations are gaps.
4. A clicked visit is a browser reference with a visit and at least one login
   intent in the interval. Linked visits also have a trusted visit fact.
   Separately, completed sign-ins count server starts with a matching, verified
   finish. Unmatched attempts can include abandoned or interrupted flows. Check
   queue warnings for erasures or undelivered events older than an hour, and
   reconcile the source counts before interpreting the comparison.

**Measurement coverage**

- [Product](../apps/analytics/src/dashboard.ts) uses complete UTC days. Activity
  counts unique observed external owners over 1, 7 and 30 days and owners active
  on two or more of the last seven days. Count login clicks separately from
  successful sessions. Event totals and unique owners are independent stages. A
  click has no person identifier. Never divide sessions by clicks to infer
  linked conversion. Daily signup cohorts cover 90 days with activation, first
  paid credit, repeat purchase and exact D1, D7 and D30 retention. Each ratio
  uses its own denominator and cutoff. A lagging projection displays its cutoff.
- The reporting floor is ten owners per segment and ten eligible accounts per
  rate. Visit and login totals require ten linked accounts with a click. Action
  breakdowns need ten linked accounts in each action. Free Credits uses ten
  distinct verified claim accounts. The threshold protects small groups only. It
  does not guarantee anonymity or protect every small numerator. A dash can
  indicate missing data, immature cohorts or suppression.
- [Gateway](../apps/gateway/src/edge/operator.ts) counts retained committed keys
  and distinct owners, plus 7 or 14 complete UTC days of admitted external
  requests by provider. Exclude Playground and unfunded managed attempts. The
  private External API report needs ten distinct owners per nonempty funding
  class to show the Gyblos breakdown. If free, welcome or unknown falls below
  that threshold, hide the entire breakdown, including the other cells. Keep the
  provider total subject to its own threshold. For private grant comparison,
  exclude ambiguous GitHub identities before pagination. An invited workspace
  and an earlier open workspace keep separate data and consent. Upgrade the
  strict admin reader before enabling the additional breakdown. Count distinct
  models and managed sellers without exporting their identifiers. Balance uses
  the latest ledger sequence per account. Compare lifetime credits with
  available plus held plus captured micros. Duplicate posted order references or
  inconsistent totals hide the money section. Credited orders require ledger
  entries. Open orders, deposits and cumulative authorizations have no weight in
  credit consumption. Authorized margin is a separate calculation.
- [Free Credits](../apps/free-credits/src/operator.ts) independently reconciles
  grants against reported use, pending maxima and remaining spendable or expired
  amounts. Optional welcome matching uses a separate binding and consent cutoff.
  Financial snapshots show their own timestamps and warn after one day. The
  admin repeats the arithmetic checks before rendering.

**Local evidence**

- [x] [Authorization and dashboard tests](../tests/analytics-admin.test.ts)
      verify role checks before reads, wrong issuer and audience, expired
      assertion, disabled and empty states, source outages, missing audits,
      small denominators, stale balances and a mismatched financial total. Ten
      accounts generate 20 successful events over two days. Calls exactly at the
      cutoff are excluded. The panel renders 6/10 and 3/10 as 60.0% and 30.0%.
- [x] [Source fixtures](../tests/analytics-sources.test.ts) apply real
      migrations to temporary SQLite stores. Ten accounts yield 82,500,000
      available, 5,000,000 held and 12,500,000 consumed micros. A one-owner
      provider is hidden. Ten 5,000,000-micro grants include one expired grant.
      A 500,000 reservation followed by 200,000 reported leaves 44,800,000
      spendable across nine grants.
      [Reservation tests](../tests/free-credits-usage.test.ts) cover parallel
      open reservations and replay rejection.
- [x] [Admin workerd](../tests/analytics-admin-worker.test.ts) uses an ephemeral
      signing key, an intercepted public key request and a stub RPC. The
      separate [analytics workerd test](../tests/analytics-worker.test.ts)
      executes the named report binding against local D1, verifies audit and
      expiry and preserves closed HTTP. Run these with the source fixtures and
      the prior phase suites.
- [x] The expanded synthetic dashboard initially had four clipped metric tables
      at 390 CSS pixels. The layout now uses the width of each table container,
      with labeled cells on narrow screens. The
      [client report test](../tests/analytics-client.test.ts) caught the missing
      row label before the change. In Firefox, Tab reached all 38 interactive
      stops at 390, 768, 1024 and 1440 CSS pixels. Enter operated the disclosure
      and the 14-day navigation worked. The page and metric matrices fit each
      viewport. Additional size checks from 320 to 1440 pixels and visual
      inspection covered acquisition, the client clock and review queues. Links
      and section targets resolved in all twelve local window and provider
      combinations. The example numbers are synthetic.

- [ ] Verify full keyboard traversal, independent source reconciliation and
      service isolation in an authorized staging deployment. Review query plans
      and latency at scale. Measure both cold reads and five-minute balance
      refreshes. Check freshness against producer delivery before interpreting
      any figure.
- [ ] Confirm production coverage and unit economics with independent settlement
      evidence before drawing business conclusions.

### Private pilot measurements

**Local implementation.** The default configuration collects no product data.
Use the [operator settings](gateway.md#private-reporting-options),
[decision record](adr/0100-private-gateway-analytics.md) and
[four-Worker rehearsal](../tests/analytics-pilot.test.ts) together. The
dashboard has no access to signing keys, raw grant claims, customer operations
or payment tools. The gateway owns exceptions to admission, captures and seller
assignments. Free Credits owns reported promotional spend.

For a
[two-buyer rehearsal](managed-channel-lab.md#test-two-private-free-buyers),
group Activity by request ID and key. A cancelled admitted stream uses quota
once. Leave missing usage unknown. Count a replacement as a new request and
exclude idle SSE comments from the timing of the first token. Check each
admitted timing against its request. An account-level rejection before admission
has no request row. A slot refusal after admission has an error row. Two keys
owned by one invitee still represent one account. Keep optional product
collection disabled in the private trial.

#### Comparing developers

- The [ordered path](../apps/analytics/src/onboarding.ts) starts with each
  consented browser visit's earliest retained login page view. Use the selected
  7 or 14 UTC days ending seven days before the cutoff. Allow each visit exactly
  seven elapsed days of follow-up. Require a click after the page view, a
  gateway-owned visit link and a verified session after the click. Several
  clicks are one clicked visit. Count authenticated visits for the click-through
  rate. Deduplicate by account at the first matched sign-in for the remaining
  steps. Require signup between click and sign-in, a committed key, first
  external success after issue, success on the signup day and next UTC day, then
  first and second distinct credited orders, in order. Hide every step below
  ten. Client clock skew, missing clicks, returning accounts and purchases in
  another order can shorten this path. Use the independent activity counts and
  30-day cohorts alongside it.
- [Friction](../apps/gateway/src/edge/friction.ts) uses eligible opted-in
  owners. Signup and newly issued key cohorts have seven elapsed days to mature.
  Nearest-rank p50 and p95 measure elapsed milliseconds from signup to the first
  success, separately for external API and Playground, or to the first
  authenticated error. Include pre-admission refusal observations when timing
  collection is active. A cancelled request never activates an owner. The owner
  failure rate and the number of issued keys with no success use different
  denominators. One owner with two new keys and one success contributes one
  unsuccessful key and zero unsuccessful owners. A key with no admitted request
  is unused. A managed attempt rejected before the seller reservation counts as
  attempted and stays unused. The managed call must match the same owner,
  request and key to count as an admission.
- Measure return to each approved public model on a second UTC day of the
  selected period. For latency, take the first valid, finalized successful
  external stream per owner with a full following UTC day available. Compare a
  later successful API day in the same window across first-text bands below 1 s,
  1 to under 3 s and 3 s or more. Differences show association. Owners first
  seen earlier have longer opportunities to return.
- BYOK-first conversion requires coverage from signup and a complete 30 days
  after first BYOK success. Exclude a prior or simultaneous Gyblos success.
  Treat a managed success with a positive matched capture as a separate paid
  step. First-use milestones cover the current UTC day and the previous 90
  complete UTC days, grouped by consent day. Current mix counts successful
  external calls on Gyblos or managed routes versus BYOK. Include only known
  input and output counts in token share. Show coverage and suppress the
  three-way account split together if a small group could be derived by
  subtraction.
- An authenticated managed 404 counts towards unavailable model demand. Only
  explicitly configured names are reportable. Other managed names enter one
  group. An absent BYOK connection never creates managed demand. A capacity
  rejection needs a managed request record with final 429 and no managed
  reservation. Quota refusals without a request row, seller 429s after
  admission, missing funds and reconciliation blocks are different outcomes.
  Under the current admission policy a full pool has no chosen seller. Report
  the affected public model rather than assigning the loss to one provider.
- The generated
  [Gateway migration](../apps/gateway/migrations/0009_gateway_analytics.sql)
  adds first-use milestones, bounded daily refusal groups, checkout outcomes,
  alternate selections and collection coverage. Keep refusal, route and checkout
  evidence for 30 days. A member deletion cascades to linked rows. Scheduled
  cleanup removes expired rows and older hourly markers. Preserve the schedule
  and writer binding while draining withdrawals. Background observations are
  best effort. A missing observation cannot establish zero loss.

#### Marketplace accounting

- The operational Workers keep independent
  [numeric snapshots](../packages/worker/src/snapshot.ts) of the lifetime
  balance and grant totals. A read within five minutes of the last calculation
  reuses that row and shows its own cutoff. An expired row cannot satisfy a new
  read. An invalid source returns unavailable. The source ledger and grants
  remain authoritative for transactions. Only the administrator's totals use
  this projection. Simultaneous cold readers can compute the same totals and the
  newest completed cutoff wins.
- [x] [Source tests](../tests/analytics-sources.test.ts) verify that a second
      read at 299,999 ms prepares neither lifetime query, and that inconsistent
      balances disappear at exactly 300,000 ms. A fresh owner query still
      detects inconsistent intermediate holds immediately.

- [Sign-in and setup](../apps/gateway/src/edge/attention.ts) require ten
  distinct verified accounts for the start cohort. A first exit code belongs to
  one flow and an HttpOnly visit cookie. A successful session always wins. A
  missing terminal response counts as pending until the challenge window
  expires, then as presumed abandonment. A decline is a browser hint. Other web
  callback errors include invalid callbacks and unverified identities.
  Historical starts without exit data cannot distinguish those cases. Each
  provider or claim outcome also needs ten distinct currently eligible members
  in the selected complete days. Daily counters contain no key value, provider
  name, model, claim amount or free text. Cleanup runs with the other 30-day
  signals and owner withdrawal cascades.
- [Reservations and reviews](../apps/analytics-admin/src/issues.tsx) use the
  source read time. Unresolved calls must match owner, ceiling, creation time,
  hold operation and reference with no terminal entry. A mismatch suppresses
  both reservation rows. The due subset uses the call's review timestamp. Each
  row requires ten owners. Card review totals match original credits exactly
  once. Exposure measures the original order value. It cannot establish a loss
  or a refund amount. Only a verified webhook with a matching posted order and
  consent qualifies for a reason. An earlier unmatched notification still flags
  the payment in the ledger. It stays unclassified unless a matching
  notification arrives later. Disputes and refunds can overlap. Each reason
  counts once per order in retained evidence. These measurements take no action
  on reservations, credits, eligibility or sellers.
- [Financial reports](../apps/gateway/src/edge/operator.ts) validate each
  movement in ledger sequence per owner. A posted top-up needs its order,
  matching owner, positive whole cents converted exactly to micros, nonempty
  unique proof, matching operation and a posting timestamp at or after order
  creation. The [shared predicate](../apps/gateway/src/edge/posted-credit.ts)
  applies to the funnel, balance, welcome conversion and checkout comparisons.
  Inconsistent postings suppress the affected week's card alert sample. Validate
  available and held balances independently, including intermediate holds,
  captures and releases. A mismatch hides the balance. Validate each grant
  against remaining, reported and reserved amounts and require one verified
  claim per grant. Ten node IDs alone never qualify.
- [Economics](../apps/gateway/src/edge/economy.ts) uses the selected complete
  days. A recognized capture needs its exact hold, owner, operation, time,
  amount and per-call approval. Reject missing, fractional, inconsistent or
  unmatched evidence. Exclude releases and pending holds from revenue. Group by
  approved model, seller, provider or shared buyer. The same call appears once
  in each applicable dimension. Never sum across dimensions. Use USD micros
  minus USDC atomic units at nominal parity. This is an authorized gross margin.
  It does not establish settlement, fees, exchange effects or net profit.
  Alternate route cost counts matched spend for a chosen route other than the
  first candidate. It cannot establish the price of an unused route or
  incremental retry cost.
- Reserved slot share clips every reservation to the selected interval and
  divides total milliseconds held by interval length times currently configured
  slots. Pending reservations remain busy through the cutoff. A changed slot
  limit or seller assignment can distort this estimate. It measures gateway
  reservations and cannot establish GPU utilization.
- Optional operator input `CHANNEL_SNAPSHOT` has `asOf` in Unix milliseconds,
  `asset` equal to `USDC`, `complete` equal to true and a `channels` array. Each
  item has a unique random UUIDv4 `id` for that statement, the approved `seller`
  label, boolean `open`, and nonnegative safe integer `deposit`, `claimed` and
  `refunded` atomic units. Never use an address or journal. Outstanding capital
  is the sum of deposits less claims and refunds. Closed channels must balance
  to zero. Withhold stale, future, partial, repeated, ambiguous or out-of-scope
  input. A valid snapshot is at most one hour old and its sellers meet the
  reporting minimum. Completeness is an operator assertion. There is no live
  chain reader in the reporter. The separate
  [settlement check](analytics-data-health.md#reconcile-the-closed-day) binds a
  private reconciliation to the captured calls. It never infers paid usage from
  outstanding capital.
- [Welcome attribution](../apps/gateway/src/edge/welcome.ts) uses a separate
  private binding and disclosure cutoff. Both owners verify GitHub accounts. For
  each read, the gateway sends a new nonce, current UTC cutoff, temporary
  matching codes and signup, first successful API use and first confirmed credit
  times. Codes are SHA-256 digests over the versioned prefix, nonce and verified
  numeric ID. They are pseudonymous and meaningful to the trusted recipient. No
  raw ID, grant identifier, node, credential, payment proof or amount
  accompanies them. Do not log these messages. The receiver recomputes codes in
  memory and returns only aggregates. Both owners page by account in groups
  of 256. The trusted call accepts at most 8,192 consenting accounts and 1.5
  MiB. The gateway stops waiting at 2.5 seconds. The receiver matches successive
  claim pages until the roster is resolved, the source is exhausted or its own
  deadline expires. An incomplete read yields no attribution. Compute conversion
  ranks across all matches, never averages of page ranks.
- [Free Credits](../apps/free-credits/src/attribution.ts) considers signups in
  the last 90 complete days with consent from signup and a subsequent claim. The
  subsidy is reported grant spend before the UTC cutoff in the linked cohort
  divided by the accounts activated within seven days. Reconcile the current
  balance against all reports and open reservations separately. Require one
  claim with exactly the issuance timestamp. Select rows if either timestamp
  falls within the reporting window. For matched participants, compare both
  timestamps before excluding a claim that predates signup. Reservations must
  start on or after issuance and strictly before expiry. A seller can report a
  valid reservation after expiry. Do not silently drop an inconsistent matched
  grant even when ten other accounts would qualify for reporting. Later reports
  cannot change the previously closed subsidy or exhaustion date. Both the
  cohort and activated group must qualify. This excludes marketing and
  infrastructure costs. Exhaustion requires fully reported spend equal to
  budget, no pending reservation and 30 days of follow-up from the last positive
  report. Count a first credit before exhaustion separately. Conversion uses the
  first credit at or after exhaustion and strictly before day 30 among all
  mature exhausted grants. Report p50 and p95 delay only for ten or more
  converters.

#### Internal alerts

[Weekly comparisons](../apps/gateway/src/edge/comparisons.ts) end at the latest
Monday 00:00 UTC. The [dashboard](../apps/analytics-admin/src/alerts.tsx)
evaluates deterministic rules during an approved read. There is no outbound
notification, external evaluator or automated change to a route or price. Wait
for two complete weeks with an hourly collection marker, current product and
gateway cutoffs, healthy queues and ten eligible accounts per comparison group.
The marker proves an observed healthy sync in that hour. It cannot prove that
every event arrived. Missing coverage suspends the affected rules.

| Rule                | Trigger and denominator                                                                                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activation          | A relative drop of at least 15% in seven-day external activation per eligible signup, against a positive baseline. Compare signup weeks ending one week earlier. Require three weeks of collection.                                                                                                           |
| Seller first output | Current p95 at least three times the prior positive p95 for the same mapped seller. Use finalized successful external streams with valid first-output timing and enabled timing coverage.                                                                                                                     |
| Authorized loss     | Negative authorized gross margin on a qualified managed model in the latest complete week. Withhold if capture evidence fails reconciliation.                                                                                                                                                                 |
| Card failures       | Higher verified failed checkouts per created card checkout, grouped by checkout creation week. Require enabled checkout coverage. Deduplicate notifications, distinguish expiry and exclude orders subsequently credited. Pending and expired orders are never failures. A late webhook can revise this rate. |
| Capacity            | Rising full-slot rejection rate for the same managed model, at least 10% of admitted plus full-slot attempts and at least ten affected accounts. This pilot heuristic suggests an investigation.                                                                                                              |

#### Local verification

- [x] Retain the shared five-dollar offer when integrating the current gateway.
      Check the welcome action, gateway trial, reference links and regenerated
      decision index. The analytics decision has its own number.
- [x] [Attribution](../tests/analytics-landing.test.ts) and
      [console interactions](../tests/gateway-interactions.test.ts) exercise
      both consent checks, catalog rejection, terminal replay, a late click,
      erasure, expiry and first touch. Two suites initially failed to load the
      missing SDK and console entries. All 45 focused cases passed. The local
      three-Worker exercise ran a real website session and RPC through two
      temporary D1 stores with an offline synthetic visitor. The first click
      consumed the code on arrival and withdrawal removed its row. Firefox
      showed the link on both homepages at 390 and 1440 pixels. The enabled and
      disabled website builds each passed 165 tests including local HTTP
      routing. Both use the committed paper and offline fallbacks for release
      and network statistics.
- [x] [Outcome reports](../tests/analytics-issues.test.ts) and
      [webhook checks](../tests/analytics-signals.test.ts) exercise nine and ten
      owners, disposition totals, late completion, mismatched holds, replay,
      missing consent, invalid signatures and an unposted review. Seven red
      cases preceded source and UI changes. The focused eleven-file product
      check passed 56 cases with no skips or cancellations. All card traffic was
      synthetic.
- [x] [Web](../tests/gateway-web-auth.test.ts) and
      [device, connection and claim outcomes](../tests/analytics-outcomes.test.ts)
      cover visit-bound decline hints, terminal challenges, pending polls,
      cancellation, duplicate callbacks, completed sessions, consent withdrawal
      and a broken analytics sink. Six missing-behavior assertions failed first.
      All 24 focused auth, provider and welcome cases passed after the change.
      [The buyer](../tests/gateway-trial.test.ts) distinguishes an existing
      grant from a response following an eligible preview. An older buyer may
      omit the distinction. Only the grant owner can count an actual issuance. A
      GitHub decline records only what the callback reported. A successful key
      save is storage evidence only.
- [x] [Delivery tests](../tests/analytics-throughput.test.ts) exercise a lost
      acknowledgement with 640 successful calls, 2,650 calls across retries,
      1,750 with a failed wakeup and withdrawal between pages. A forced recovery
      sweep picks up an older terminal call once.
      [Worker rehearsal](../tests/analytics-pilot.test.ts) drains 1,410 calls
      across ten accounts with one scheduled invocation, a local queue and
      private service bindings over local D1.
- [x] [Batch checks](../tests/analytics-receiver.test.ts) use 64 facts from 16
      accounts over two UTC days. Statement preparation decreased from 192 to
      six for a mixed batch. An inference-only batch uses two. The transaction
      rejects a conflicting event and preserves the prior totals.
- [x] [Volume checks](../tests/gateway-performance.test.ts) verify 8,202
      requests with identical start times and p95 of 7,791 ms. The private
      [grant comparison](../tests/analytics-grants.test.ts) matches 1,021
      eligible accounts among 1,033 claims, checks the global delay percentile
      and confirms indexed ownership checks with SQLite query plans.

- [x] [Onboarding](../tests/analytics-windows.test.ts) covers repeated browsers,
      order of milestones, 7/14 day selection, payer deduplication and immature
      or small steps. Thirteen verified visits from twelve accounts remain
      twelve accounts.
- [x] [Friction](../tests/analytics-friction.test.ts) and
      [signal capture](../tests/analytics-signals.test.ts) cover first-use
      timing, repeated use, BYOK conversion, absent usage, checkout replay,
      fallback selection, unavailable models and capacity.
- [x] [Economic fixtures](../tests/analytics-economy.test.ts) and
      [independent source checks](../tests/analytics-sources.test.ts) exercise
      pending holds, invalid credit matches, compensating differences, stale
      capital, sparse aliases and shared buyers. Twelve captures of 1,250 micros
      and twelve authorizations of 1,000 atomic units produce 3,000 micros of
      authorized spread per dimension.
- [x] [Posted order fixtures](../tests/gateway-journey.test.ts) include one
      valid order alongside an empty proof, a zero amount and an early posting.
      Only the valid order advances the funnel. Compare with the grant and
      weekly alert fixtures to verify the same evidence requirement.
- [x] [Grant fixtures](../tests/analytics-grants.test.ts) cover a shared buyer,
      withdrawn members, sparse conversion delays, invalid proof and unavailable
      matching. Of twenty mature exhausted accounts twelve convert within 30
      days, five bought earlier and three miss the deadline.
- [x] [Alert fixtures](../tests/analytics-alerts.test.ts) cover all five rules,
      exact thresholds, missing hours, incomplete weeks, stale readings and
      invalid evidence. The [local rehearsal](../tests/analytics-pilot.test.ts)
      exercises the private grant binding without external access.
- [x] Measure sequential seven-day product and gateway reads in the local SQLite
      D1 fixture, excluding setup. Seed 50 and 500 opted-in accounts created 11
      days before the UTC cutoff, one key each, 200 finalized external streams
      per account 70 minutes apart, alternating network and BYOK. Include
      matching success facts, visit and activation milestones and three weeks of
      hourly markers. Check the ordered return, successful key owners and route
      population against the seeded account count. Four reads after combining
      the signup cohort queries took 55–58 ms at 10,000 requests and 567–584 ms
      at 100,000. The earlier separate queries took 751–1,031 ms at 100,000.
      These ranges exclude live network, money and grant matching costs. They
      give no deployed D1 latency or capacity bound.
- [ ] Obtain separate authorization for production deployment. Reconcile
      statements with independently verified balances and settlement, assess
      true acquisition cost, approve a resource budget and measure live source
      coverage before interpreting the pilot as representative.

### Local client summaries

The [local adapter](../packages/runtime/src/client-summary.ts) resolves the
[configuration](../packages/config/src/home-analytics.ts) once at composition.
Only the exact value `1` enables a surface. Neither flag activates a gateway
cookie, public receipts, OTel, wallet operations or a network sender.

| Surface             | Opt-in variable            | Summary file                                       | Timing boundary                                                                                                                                                                   |
| ------------------- | -------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal buyer chat | `GYBLOS_CLI_ANALYTICS`     | `analytics/cli.json` under the product home        | Before each submitted turn through the first accepted terminal answer fragment, after control filtering. Exclude reasoning, progress lines and JSON output from first-text ranks. |
| Desktop chat        | `GYBLOS_DESKTOP_ANALYTICS` | `analytics/desktop.json` under the Desktop profile | Before chat execution through the first text accepted by the main-process delta callback. This includes local waits. It cannot measure renderer paint.                            |

Use the same SDK entry to add a consumer after boundary review. The app owns
opt-in, the clock and the summary sink. Give each admitted turn its own span.
Call `text()` only after a successful nonempty write. Set `buffered()` before
the first write if a streaming request returned ordinary JSON. Call exactly one
of `complete()`, `fail()` or `cancel()`. A repeated finalization is inert. The
SDK cannot parse model output and accepts no text as an input.

```ts
import { createLocalMeter } from '@gyblos/sdk-analytics/client';

const meter = createLocalMeter({ enabled, now: () => performance.now(), save });
const span = meter.start(streaming);
try {
  await runChat((fragment) => {
    write(fragment);
    if (fragment && !signal.aborted) span.text();
  });
  if (signal.aborted) span.cancel();
  else span.complete();
} catch (error) {
  if (signal.aborted) span.cancel();
  else span.fail();
  throw error;
}
```

A report contains version, sample and stream counts, completed, cancelled,
empty, failed and interrupted outcomes, timing coverage and nearest-rank p50,
p90, p95 and p99 in milliseconds for first text and elapsed duration on
completed streams. Only the latest 256 admitted measurements of this process are
retained in memory. The two clients have separate filenames. Each write
atomically replaces one snapshot, limited to 4 KiB. It never reads or merges an
older report. Concurrent instances using one file have last-writer-wins
semantics. Keep separate profiles for independent runs.

Writes coalesce while storage is busy. A refused path, stalled disk or failed
save cannot alter admission, output or settlement. A crash can lose a pending
update. `flush()` is available for tests. Keep it off request and payment paths.
`withdraw()` clears in-memory observations and pending work. It cannot cancel an
already issued write. Unset the relevant variable and restart to stop
measurement. After exit, remove only that summary file to erase it. The local
summary has no operator audience or cross-account threshold. It stays on the
device and never contributes to the private dashboard.

- [x] [Application tests](../tests/local-client-analytics.test.ts) and
      [boundary fixtures](../tooling/boundaries/analytics.test.ts) initially
      detected missing adapters, the absent text notification and the missing
      restriction to the client entry. A focused chat run passed 96 tests across
      CLI and Desktop with synthetic local responses. A second run passed 22 SDK
      and integration tests including graceful stop and withdrawal while a write
      is queued. The two runs overlap.
- [x] Run the executable boundary check after the fixture tests. The first
      repository run caught two imports from the CLI observer outside the buyer
      namespace. The corrected
      [boundary test](../tooling/boundaries/analytics.test.ts) now exercises its
      buyer dependency and rejects the unscoped path. The full check passed
      across 4,916 modules after integration. The
      [Worker privacy check](../tests/worker-observability.test.ts) requires
      both collection switches to be explicitly off in the example
      configuration.
- [x] A broken response after text, a completed stream, a cancellation and one
      buffered reply yield four Desktop outcomes with one timed completion. Each
      issues exactly one request. Two clients sharing a temporary profile keep
      separate aggregate files. Unix snapshots use mode 0600. An occupied output
      path leaves the answer unchanged. No real inference, wallet or remote
      service is involved.

### Client timing evidence

- [x] [SDK timing](../tests/sdk-analytics-client.test.ts) and
      [Playground](../tests/gateway-client-timing.test.ts) establish the
      monotonic clock before the request. Stop the first-text clock when the
      consumer accepts a nonempty content delta. Ignore empty chunks, reasoning,
      tool calls and rejected writes. Preserve zero, exclude buffered answers
      from first-text ranks and retire active measurements at withdrawal. A
      failed stream after text counts as interrupted even when HTTP
      returned 200. This measures application delivery. Browser paint and other
      developers' clients remain unobserved.
- [x] The [structured output test](../tests/gateway-client-timing.test.ts)
      initially returned no time for an OpenAI-compatible content list. The
      gateway now recognizes a thinking block at 19 ms and answer text at 62 ms.
      Playground delivers only the concatenated answer parts. Unknown or
      malformed lists produce no partial text measurement. Passing provider
      frames through the gateway still follows the existing forwarding and
      settlement logic. A browser build checks that only the engine's content
      constants are included.
- [x] [Client reports](../tests/analytics-client.test.ts) first failed on the
      absent projection and unhandled timing payload. The focused run passed 49
      tests after wiring the SDK, gateway and private reader. Replaying 155
      reports from 11 linked visits yields 144 streaming, 122 with observed text
      and 100 completed streams with text. Exact nearest ranks p50, p90, p95 and
      p99 are 49, 89, 94 and 98 ms. Removing one contributing account hides the
      timing distribution. Removing another hides the complete summary.
- [x] The [workerd integration](../tests/analytics-worker.test.ts) submits ten
      responses twice through the private browser binding. It rejects missing
      visits. Move the fixtures into the last complete UTC day in temporary D1
      and read the report through the operator binding. Ranks for delays 0
      through 9 ms are 4, 8, 9 and 9 ms. Forgetting the first linked visit hides
      the summary. This checks the Worker query and its service boundary in
      addition to the SQLite fixture.
- [x] Store only the validated tuple of streaming flag, outcome, nullable first
      text and elapsed milliseconds in the existing intent dimension. Reject
      extra fields, inconsistent clocks and durations above one hour. The
      gateway requires workspace consent and a current session. The Worker uses
      only visits linked by a trusted fact before the cutoff. Untrusted
      measurements never increment activations, recognized usage or payments. D1
      sorts the eligible samples for the selected closed UTC window. The panel
      never receives raw samples. No additional migration is required for
      timing.

### Phase 2 local evidence and rollout limits

The [Worker](../apps/gateway/src/edge/worker.ts) supplies the ingress timestamp
and background execution context. The [parser](../apps/gateway/src/usage.ts)
keeps numeric observations only. The
[writer](../apps/gateway/src/edge/observation.ts) uses the operational gateway
D1 database. Migration `0009_gateway_analytics` adds one row per observed
request and separate daily access counters. No event goes to the product SDK or
public collector. See
[operator controls](gateway.md#optional-inference-performance). Turning
collection off hides the report without changing legacy summaries.

The [account report](../apps/gateway/src/edge/performance.ts) uses the current
UTC day and 29 preceding days by request start. It reads 512 rows at a time
ordered by start time and request ID. Pin the rowid ceiling at the beginning of
the read. Existing rows can still reach terminal states during a scan. Aggregate
counters incrementally and retain numeric samples for exact ranks. Memory still
grows with measured samples. A failed page hides the report. It returns the 25
largest segments and flags truncation. Segment totals overlap. Key and seller
numbers are local to one report. Seller and transport require an owned managed
call. At admission the Worker distinguishes free and welcome routes for shared
buyers, managed credits and BYOK. A dedicated native buyer selects the source
after admission. Keep these requests and older rows without authoritative
funding unclassified. Do not infer a funding source from the price, token count
or buyer node. Provider and model identify the route selected by the gateway.
They cannot establish hardware performance. Access counts require verified
identity and carry an HTTP status. Refusals without a managed call cannot
inflate admitted inference totals.

Version 1 ends total duration after terminal bookkeeping. The first output clock
accepts text, reasoning or a meaningful tool delta. Missing writes, ongoing
requests and unsuccessful finalization are disclosed separately. These
indicators can overlap. A successful percentile requires confirmed finalization.
Coverage counts known values among observed eligible requests. Missing timing
rows have unknown stream type and are reported separately. The
[Activity panel](../apps/gateway/src/web/InferencePerformance.tsx) marks tails
below 100 samples. Exact ranks use raw samples. First-output hourly and daily
histograms use inclusive upper bounds in milliseconds of 100, 200, 500, 1,000,
2,000, 5,000, 10,000, 20,000, 30,000 and 60,000. Overflow ranks are null. These
histograms are derived on read and expire with source observations.

Text speed estimates
`(completion_tokens - 1) × 1000 / (last_text_ms - first_text_ms)`. Chunking can
distort it. Missing usage, multiple choices, mixed outputs, invalid reasoning
details, unreliable clocks or zero intervals suppress it. Cached input and
reasoning output are validated subsets. Never add them to total tokens. Reported
sums can be partial.

Run `node --import tsx --test tests/gateway-performance.test.ts` with temporary
homes. The fixtures verify 60/90/150 ms reasoning/tool/text, 50 tokens/s for 11
tokens over 200 ms, unequal hour weights, a UTC rollover, two owners, 81
in-window requests versus 80 recent rows, key revocation, failed finalization
and cancellation on both sides of first output. A synthetic denied hold counts
only as a 402 refusal. Two subsequent synthetic captures leave 4,999,600 micros
available and zero held even with the second timing insert rejected.

The Worker fixture checks that an invalid credential schedules no account write,
a valid credential with a malformed request records a 400, and scheduled cleanup
after opt-out removes both expired counters and timing rows. Run the gateway
build and render the panel with absent, unavailable and populated reports.
Expect no panel, an unavailable message and a table with p99, first answer text,
the 402 counter and a low-sample warning, respectively. Static rendering does
not verify browser interaction or layout.

Focused regression coverage includes all `tests/gateway-*.test.ts`, Drizzle
migrations, Worker entrypoints and observability, collector first text, buyer
telemetry, documentation links, content and PR-number checks. Also run
`pnpm typecheck`, `pnpm --filter @gyblos/gateway db:check`, the gateway build,
the gateway, analytics, worker-layer and reachability boundary tests, scoped
ESLint, comment budgets, boundaries and reachability checks.

For a local comparison use the SQLite D1 console fixture and a synthetic
Playground stream of two text frames, usage (4 input, 2 output) and DONE. Warm
each arm with 16 calls. Alternate order over six pairs of 16 calls at
concurrency two, recording a 5 s deadline violation as an error. Await
background tasks at each block boundary. Count logged SELECT and mutation
statements. This excludes dashboard reads and counts statements, not billed D1
rows.

| Collection | Requests | p50 / p95 / p99 ms   | Requests/s | Process CPU ms | Reads / writes | Drops / errors |
| ---------- | -------: | -------------------- | ---------: | -------------: | -------------- | -------------- |
| Off        |       96 | 2.96 / 11.36 / 17.40 |        400 |         175.61 | 192 / 192      | n/a / 0        |
| On         |       96 | 2.48 / 4.67 / 5.46   |        641 |         138.74 | 192 / 288      | 0 / 0          |

All 112 enabled observations including warmup persisted. The small shared-host
sample establishes one extra mutation per completion. Scheduling noise prevents
a speedup claim. Keep the rollout box open pending an agreed budget, repeated
Worker and D1 measurements, production-like streaming and large summary reads.
No deployment, live account data or funded transactions are needed for fixtures.

### Local acceptance checklist

#### Consent, time boundaries and financial reconciliation

- [x] [Linked visits and shared devices](../tests/analytics-consent.test.ts). A
      stale tab with a matching session can withdraw account consent. A visit
      token alone and a different account cannot. Assert zero memberships and
      deliveries plus two erasures. A linked visit accepts no new anonymous
      attempts or exits. Sign-out clears visit and login references even during
      a pause or with Global Privacy Control. A returning account links a fresh
      visit at successful sign-in. Replace the session and visit together. The
      old preference must get 409 and leave both accounts unchanged. Repeat
      after withdrawal and re-enrollment with a stale browser-only action.
      Verify that the two controls send distinct requests.
- [x] [Device](../tests/analytics-consent.test.ts) and
      [GitHub](../tests/gateway-web-auth.test.ts) sign-in. Give consent in a
      second tab after authentication starts. The first tab still signs in,
      without creating a membership. Check a replaced preference, stale form,
      incorrect revision, missing flow, expiry and replay. The negative device
      cases must leave zero linked visits, deliveries and received facts.
      [Client tests](../tests/gateway-login-ui.test.ts) check the login header.
      In Firefox, use two tabs with the React sign-in form, local gateway and
      simulated GitHub bridge. Request a device code in the first tab before
      opting in on the second. Complete the original request. Expect a session
      and zero memberships. Both login buttons on the second tab must send the
      displayed revision. Completing its device flow must enroll exactly once.
      Deliver two overlapping start responses in reverse order. Test GitHub and
      device sign-in with and without flow cookie cleanup. Authentication still
      completes. Only the original consented attempt can enroll an account.
- [x] [Browser events](../tests/analytics-client.test.ts) reject a missing or
      superseded visit revision on both anonymous and authenticated requests.
      Check 409 and zero rows before a matching request writes exactly one.
      [Client checks](../tests/gateway-interactions.test.ts) cover queue
      invalidation and the header on both console and landing requests.
- [x] [Withdrawal cutoff](../tests/analytics-consent-cutoff.test.ts). Delay
      another device's login batch until withdrawal and erasure delivery finish.
      The old choice must leave zero memberships and zero deliveries. A fresh
      choice creates one membership. Interrupt browser opt-in during validation
      and just before the write. Expect 409, no cookie and no membership in both
      cases. A simultaneous choice cannot override withdrawal. A later explicit
      choice succeeds. Check the cutoff at days 29 and 30 during a collection
      pause.
- [x] [Browser preference](../tests/lab/gateway-privacy.test.ts). A notification
      from another tab stops collection immediately. The other tab may belong to
      a different account. Abort pending requests, ignore late replies and ask
      for a reload before displaying an unverified setting. Check an enabled
      account and an opt-in still in flight. The initiating tab must keep the
      confirmed result without receiving its own notification.
- [x] [Withdrawal during delivery](../tests/analytics-throughput.test.ts).
      Withdraw while receiving the first batch for 130 calls. Only the first 64
      facts reach the receiver. The next maintenance pass erases them.
- [x] [Daily projections](../tests/analytics-projections.test.ts). Removing one
      of eleven participants requeues the signup partition, including after the
      final refresh on day 90. Day zero stays open until the next UTC day.
      [Visit counts](../tests/analytics-windows.test.ts) exclude links at or
      after the cutoff. [First successes](../tests/analytics-signals.test.ts)
      survive the complete last UTC cohort day.
- [x] [Interleaved cleanup](../tests/analytics-cohort-cleanup.test.ts). Finalize
      2,011 signups and activations on day 90. On day 91 delete the first 2,000
      rows, withdraw one of the remaining eleven and refresh mid-cleanup. Both
      final counts must stay at 2,011, with no personal rows or pending day
      left.
- [x] [Streaming privacy](../tests/analytics-client.test.ts). Ten linked
      accounts with zero through nine distinct streaming participants retain the
      overall response results. Withhold streaming counts, rates and timing
      until their respective denominators qualify. Ten streams from one person
      still count as one participant.
- [x] [Key usage](../tests/analytics-friction.test.ts). Ten attempts rejected
      for insufficient credits leave ten keys unused. A subsequent admission
      changes that count even if inference fails.
- [x] [Credit cutoff](../tests/analytics-grants.test.ts). Ten activated accounts
      retain the same 2,000,000 micros of subsidy after a later report for
      100,000 micros. An unused grant contributes zero and stays in the cohort.
      The welcome balance and conversion reports share
      [per-grant validation](../apps/free-credits/src/report-validity.ts).
      Reject grants that expire before issuance. Suppress both reports for
      fractional balances, reservations, actuals, issuance, expiration or update
      times, including two fractional charges that sum to a whole amount. A
      reservation before issuance, at or after expiry, or an update before
      reservation also suppresses both reports. With eleven eligible accounts, a
      fractional issuance or a mismatched claim must suppress the entire report.
      Move one claim to just before signup and across either end of the UTC
      window while keeping issuance in range. Exclude a coherent earlier grant
      without losing the eligible cohort. Allow reporting after expiry for a
      reservation opened one millisecond before expiry.
      [Reconciliation](../tests/analytics-economy.test.ts) rejects fractional
      rows that sum to an integer and reservations dated after their capture.
- [x] [Inference](../tests/analytics-inference.test.ts). Separate cancelled
      streams before headers from cancelled buffered calls. Omitted details in a
      later usage frame cannot restore a generation rate after reasoning.
      [Desktop](../tests/desktop-stop-in-pause.test.ts) counts a requested stop
      during a pause as a local cancellation while retaining the original
      uncharged result. [Offline cohorts](../tests/gateway-analytics.test.ts)
      count a successful midnight crossing on the completion day.

#### SDK, receiver and integration checks

- [x] Versioned browser payloads reject trusted outcomes, extra properties,
      unknown versions, excessive skew and repeated identifiers within a batch.
- [x] Test type exclusions, disabled collection, withdrawal during delivery,
      bounded retries, full queue, failed sink and interleaved request scopes.
- [x] Bundle the browser entry in memory with esbuild (browser platform,
      minified ESM). The SDK inputs include browser, reference validation,
      client timing, constants and delivery. The root server module is absent.
      The local entry includes only client timing and constants.
- [x] Verify the offline fixtures for nearest rank, mature cohorts, replay,
      order counts, captures, unresolved holds and release.
- [x] Test default denial, exact origin and consent, limiter errors, invalid
      envelopes, wrong writer, concurrent retries and conflict rollback.
- [x] Apply the generated migrations to local Miniflare D1 and run the gateway
      writer and operator report bindings in workerd. Confirm a repeated signup
      with a different operation fails and HTTP receives an empty 404. Replay
      the browser fixture through the SDK and verify the two concurrently
      recorded SDK sessions map to their own owners.
- [x] Inject a failure before commit and lost acknowledgement after commit.
      Verify retry safety and prune 2,020 expired intents across pages while
      retaining the newer row. Check cleanup with ingestion disabled.
- [x] Verify the SDK adapter, gateway authorization, private binding and
      persisted facts in local fixtures.
- [ ] Confirm live collection coverage before interpreting conversion.
- [ ] Verify stream timing on live request boundaries and reconcile the
      protected dashboard with independent source queries.

### Verify persistent cohorts

- [x] [Projection fixtures](../tests/analytics-projections.test.ts) verify ten
      mature accounts, six activations, three payers, separate immature
      denominators, UTC boundaries, repeated calls and exact order deadlines. A
      known empty numerator returns 0 and an unavailable rate returns NULL.
- [x] Reorder usage and orders before signup, retry the same order, then replay
      an interrupted batch and refresh. Verify stable counts and preservation of
      the earliest qualifying orders. Reject browser submissions of the new
      trusted events.
- [x] Exercise the upgrade against the earlier schema. Verify incomplete history
      is visible without entering the eligible population.
- [x] Run nine overdue signup days through bounded jobs, preserve counts through
      day 120 and verify the source rows are removed. Inject a projection
      cleanup failure and verify raw expiry still runs.
- [x] The [local D1 test](../tests/analytics-worker.test.ts) uses the real named
      workerd binding and a local D1 database, sends duplicate and reordered
      events, invokes refresh and cleanup with a controlled cutoff, and asserts
      activation, D1 retention, paid and repeat counts after raw events expire.
      This exercises the functions, not cron delivery.
- [ ] Reconcile real gateway producers against the ledger and request store,
      measure large-day refresh costs, simulate prolonged source gaps and
      authorize the operator dashboard separately.

```sh
node --import tsx --test --test-concurrency=1 tests/analytics-projections.test.ts tests/analytics-worker.test.ts tests/drizzle-migrations.test.ts
```

### Verify the private receiver

Use temporary homes and Node 24.22.1. The workerd test uses an ephemeral
loopback port, synthetic inputs, in-memory D1 and automatic disposal. It
requires no account, wallet, API token or remote migration. The SQLite fixtures
inject storage failures separately. The Drizzle suite checks the generated
snapshot, migration hashes and schema drift. Use the repository
[database workflow](code-standards.md#d1-migrations) for future changes.

```sh
pnpm --filter @gyblos/analytics db:check
node --import tsx --test --test-concurrency=1 tests/analytics-receiver.test.ts tests/analytics-worker.test.ts tests/drizzle-migrations.test.ts
node --import tsx --test tests/worker-entrypoints.test.ts tests/worker-observability.test.ts
```

Before enabling any traffic, review the host consent and session checks,
service-binding grants, environment isolation, replay recovery, deletion
backlog, data disclosure and capacity. A local Worker test does not measure
production D1 costs, availability or global throttling.

### Run the offline projection

Use only synthetic input in this stage. Run from the repository root.

```sh
node --import tsx --test tests/sdk-analytics.test.ts tests/gateway-analytics.test.ts
node --import tsx --test tooling/boundaries/analytics.test.ts
printf '%s' '{"from":0,"until":86400000,"batches":[],"facts":[],"calls":[],"ledger":[]}' | pnpm --filter @gyblos/gateway analytics
```

The CLI reads one JSON document up to 4 MiB on standard input. The report
returns aggregates only. Invalid or conflicting records reject the whole
snapshot. The CLI emits a generic error and exits unsuccessfully. See the
[fixture builders](../tests/gateway-analytics.test.ts) for populated records.

- Use UTC milliseconds and the half-open window from the inclusive start to the
  exclusive cutoff. Supply all four arrays. Empty means known empty. Do not
  substitute an empty array for a missing feed.
- Batches contain a JSON string body and a trusted receipt time in received. The
  parser checks a five-minute clock tolerance, size, version, exact fields and
  unique IDs within each batch. Retries across batches count once. Login clicks
  and login sessions are independent counts without attribution.
- Facts use version, name, owner, operation and time. Replay identity is event
  name plus operation. Duplicate rows must agree. Each signup owner is unique.
- Calls require a unique id, owner, started, external and stream flags, status
  and nullable first and total milliseconds. Supply the stream flag explicitly.
  The legacy first delta may be reasoning or a tool. Avoid labeling it first
  text. Timing combines successful Playground and external calls. Activation and
  retention use external successes at completion, computed as started plus
  total. A missing total cannot prove the completion time. A call completing on
  the cutoff belongs to the next window. Report samples and eligible counts
  together. A missing percentile or rate is null.
- Supply the entire ledger from inception through the cutoff in USD micros.
  Include seq, owner, ref, kind, amount, time, available and held. Use a common
  opaque reference for a hold and its resolution. Replay by sequence and
  reconcile every resulting balance. Window totals are flows while available and
  held are closing balances. A consistent prefix cannot prove completeness. The
  CLI neither loads credentials nor reads databases.

Implement each phase incrementally on the branch that actually contains the
relevant service. First write failing tests for new behavior, then implement and
rerun. Use temporary homes, synthetic accounts, local D1 and mocked provider
callbacks. Do not activate payments, access real wallets, run operational gates
or deploy for these checks.

| Phase | Existing checks to extend where available                                                                                                                                             | Evidence required before checking boxes                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1     | Gateway web-auth, auth, console and trial tests, Free Credits claims and usage races                                                                                                  | Versioned event fixtures, privacy canaries, deduplication, consent matrix, retention and replay |
| 2     | Gateway stream, managed-stream, view and console tests, [collector first text](../tests/metrics-collector-first-text.test.ts) and [buyer telemetry](../tests/buyer-telemetry.test.ts) | Timing vectors, coverage, histogram bounds, load comparison and failure isolation               |
| 3     | Gateway credits, billing UI, managed recheck and USDC tests, [Free Credits atomicity](../tests/free-credits-usage-atomicity.test.ts)                                                  | Independent ledger reconciliation, access matrix, cohort fixtures and UI evidence               |

### Private pilot evidence

For the [private Gateway checks](gateway-free-acceptance.md#private-pilot), keep
product analytics off. For admitted inference, match each request ID to its
terminal Activity row and key total. With inference metrics enabled, compare
timing rows separately and report missing observations. Preserve unknown cache
counts and keep dedicated native requests in `Network · unknown`. Count
authenticated model lists and pre-admission refusals separately. Exclude
anonymous refusals and device login checks from inference totals.

The [invited account exercise](../tests/lab/gateway-credits-local.ts) with
`GYBLOS_LAB_GATEWAY_ACCESS=invited` reconciles two key totals and reported cache
reads after nine local vLLM requests. It uses simulated GitHub accounts and
grants. The [Worker check](../tests/lab/gateway-workerd.ts) denies an uninvited
third account. Its dedicated device case matches the request ID and counters
while retaining a single unclassified network sample. Neither exercise
establishes live seller coverage, external provider costs or a production
cohort. Keep the independent reporting and reconciliation checks open until
their own sources are available.

### Reproduce the integrated checks

The following acceptance evidence uses isolated synthetic fixtures. The two
website configurations exercise the same cases. Count each configuration
separately. These results cover the selected product paths and local builds.
Hosted CI, a deployed Worker and real-provider capacity are outside this check.

| Check                                                            | Passed | Failed | Cancelled | Skipped |
| ---------------------------------------------------------------- | -----: | -----: | --------: | ------: |
| Product, 139 files                                               |   1018 |      0 |         0 |       0 |
| Lab, 5 files including native local buyer and Chromium rendering |     12 |      0 |         0 |       0 |
| Architecture and test scheduling, 8 files                        |     38 |      0 |         0 |       0 |
| Documentation static export                                      |     16 |      0 |         0 |       0 |
| Website Worker with pilot off                                    |    165 |      0 |         0 |       0 |
| Website Worker with pilot on                                     |    165 |      0 |         0 |       0 |

- [x] Validate the frozen workspace lockfile offline, TypeScript, Drizzle
      histories for all three D1 databases, the ADR index, module reachability,
      scoped lint, formatting and source comment budgets. The existing function
      length and website Fast Refresh warnings are outside the new paths.
- [x] Bundle the gateway, analytics receiver, Free Credits and admin Worker
      locally. Also check the admin pilot configuration with its switch off.
      Verify that no Worker is published and no remote migrations run.
- [x] Build the Desktop application and inspect the CLI bundle inputs. Run the
      CLI ownership and coverage checks. The lab renderer needs the installed
      executable in `CHROME_BIN` when it is outside the search path. Include new
      browser cases in the
      [lab duration inventory](../tooling/ci-shard-durations.json). Run the
      shard tests before a full suite to catch a missing weight.
- [x] Validate a consented Spanish campaign through the public site Worker,
      console gateway and private receiver on loopback with temporary databases.
      Verify the impression, first click, linked arrival, consumed code and
      erasure on withdrawal. Check conflicts with a missing and a replaced
      preference revision. Exercise the expired website session with a single
      renewal after collection has stopped. The source records contain only
      catalog values and opaque references.

Use a Bash or Zsh shell in the analytics checkout with the repository Node
version and a frozen workspace install. Worker, Iroh and browser fixtures need
local sockets. On macOS set `CHROME_BIN` to the installed browser executable.
The lab uses its own temporary profile. Keep the suites serial and report each
group separately. These checks include the integrated CLI diagnostics and OpenAI
content-list fixtures.

```bash
(
  set -eu
  scratch="$(mktemp -d /tmp/gyba.XXXXXXXX)"
  trap 'rm -rf "$scratch"' EXIT
  mkdir "$scratch/home"
  if [ "$(uname -s)" = Darwin ]; then
    export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  fi
  function check_gyblos_analytics_group() {
    env -i PATH="$PATH" HOME="$scratch/home" TMPDIR="$scratch" \
      GYBLOS_HOME="$scratch/product" GYBLOS_LAB_HOME="$scratch/lab" \
      RAYON_NUM_THREADS=2 WRANGLER_SEND_METRICS=false \
      CHROME_BIN="${CHROME_BIN:-google-chrome}" \
      node --import tsx --test --test-concurrency=1 --test-timeout=60000 "$@"
  }
  check_gyblos_analytics_group \
    tests/analytics-*.test.ts tests/sdk-analytics*.test.ts \
    tests/local-client-analytics.test.ts tests/gateway-*.test.ts \
    tests/free-credits*.test.ts tests/drizzle-migrations.test.ts \
    tests/worker-{observability,entrypoints}.test.ts tests/docs-content.test.ts \
    tests/docs-{links,pr-numbers}.test.ts tests/{buyer-telemetry,metrics-collector-first-text}.test.ts \
    tests/{buyer-chat-*,buyer-cli-*,buyer-json-output,desktop-buyer-stream*}.test.ts \
    tests/{desktop-buyer-stop*,desktop-stop-in-pause,desktop-x402-*,config-ownership,local-home}.test.ts \
    tests/{engine-*openai,docs-vllm-guide,memory-observation,cli-json-verbs}.test.ts \
    tests/{free-credit-protocol,free-credit-token-bytes}.test.ts
  check_gyblos_analytics_group \
    tests/lab/{gateway-privacy,desktop-chat-stream,buyer-chat-history,cli-e2e-buyer-commands,cli-e2e-buyer-json}.test.ts
  check_gyblos_analytics_group \
    tooling/boundaries/{analytics,gateway,worker-layer,privacy,reachability,reachability-gate}.test.ts \
    tooling/{ci-shard-durations,ci-shards}.test.ts
)
pnpm typecheck
pnpm boundaries
pnpm reachability:check
pnpm comments:check
pnpm --filter @gyblos/analytics --filter @gyblos/gateway --filter @gyblos/free-credits db:check
```

The private Worker configuration must keep both `ANALYTICS_ENABLED` and
`LANDING_ENABLED` at `0`. After a local Desktop build, verify that the timing
meter is present in the main process bundle and absent from both the renderer
and buyer utility. For the CLI, inspect the esbuild input manifest for
`apps/node/src/bin.ts`. The only SDK inputs should be `client.ts` and
`constants.ts`. The browser import test checks that the OpenAI catalog loads
without Node dependencies. The website is a separate checkout. Use the
[landing verification procedure](#landing-attribution-across-repositories) in
both switch positions.

Roll out disabled first. Validate a synthetic tenant, then approved internal
traffic before broader enablement. Track ingestion lag, version rejects, drops,
duplicate rate, projection drift, reads, writes, storage and cost per thousand
requests. Disable optional emitters and pause projections on a regression
without changing the ledger. Enable the optional queue only after measuring
backlog or delivery gaps. Consider Analytics Engine only for high-volume
operational series after measuring query load. Keep exact lifecycle and
financial counts on authoritative sources.
