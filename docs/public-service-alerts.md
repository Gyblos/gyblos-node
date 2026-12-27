# Public service alerts

Operator runbook for the public services behind the mainnet launch. It covers
outside uptime checks, Cloudflare Workers Logs Monitors for Worker problem
codes, and the first checks after an alert. It does not publish a maintainer's
private contact details.

The repository is the canonical inventory of the public targets, expected
keywords, problem codes and first checks. The live monitors, notification rules,
recipient addresses, webhook URLs, account IDs, API tokens and other secrets
stay in the monitoring dashboards. Never commit them here. Creating or changing
a production monitor, deploying a Worker, changing a secret or opening
production logs is an operational action and needs the founder's approval.

## Alert routing

The founder chooses the alert channel and the people in these roles:

- `<primary>`: the first responder. Every alert goes here.
- `<backup>`: the person alerted when the primary does not acknowledge an alert
  inside the founder-chosen acknowledgement deadline, and for service-down
  alerts the founder asks to wake both people.

Until the founder decides otherwise, write the dashboard routing with these
placeholders rather than names or addresses. Service-down alerts go to
`<primary>` and `<backup>`; Worker problem-code and stale-data alerts go to
`<primary>`, with `<backup>` added after the acknowledgement deadline.

## Outside uptime checks: UptimeRobot

Use UptimeRobot monitors. Cloudflare Health Checks are not the outside check:
they monitor Cloudflare-hosted services from Cloudflare. The founder chooses
between **Free (5-minute checks)** and **Solo (60-second checks)**; the interval
is the only intended difference. In the December 2026 pricing check, Free was $0
and Solo was about $13/month monthly or $12/month annually for ten monitors;
verify the current price before purchase. The table has eleven checks, one more
than Solo's ten-monitor tier; check the next tier's price before choosing Solo.

Every monitor is an HTTPS keyword monitor using `GET`, follows redirects and
alerts only after UptimeRobot's second-location confirmation. Use the service's
default timeout unless a row says otherwise. Use UptimeRobot's own keyword
labels exactly as the rows name them.

| #   | Target                                           | Keyword rule                                                    | What it proves                                                                                                                                      |
| --- | ------------------------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `https://discovery.gyblos.com/v1/health`         | Keyword not exists (alert when missing): `"ok":true`            | The devnet discovery Worker, its custom domain and its fail-closed storage/limiter checks answer.                                                   |
| 2   | `https://discovery-mainnet.gyblos.com/v1/health` | Keyword not exists (alert when missing): `"ok":true`            | The same for mainnet discovery.                                                                                                                     |
| 3   | `https://collector.gyblos.com/v1/health`         | Keyword not exists (alert when missing): `"ok":true`            | The devnet collector Worker and custom domain answer, and its storage and limiter bindings are present; it does not read the database.              |
| 4   | `https://collector-mainnet.gyblos.com/v1/health` | Keyword not exists (alert when missing): `"ok":true`            | The same for mainnet collector.                                                                                                                     |
| 5   | `https://explorer.gyblos.com`                    | Keyword not exists (alert when missing): `Gyblos Explorer`      | The explorer answers and renders its shell.                                                                                                         |
| 6   | `https://docs.gyblos.com/en`                     | Keyword not exists (alert when missing): `Gyblos documentation` | The docs Worker answers and serves the English entry page.                                                                                          |
| 7   | `https://na1.relay.gyblos.com/healthz`           | Keyword not exists (alert when missing): `"status":"ok"`        | The relay's HTTPS service and certificate answer.                                                                                                   |
| 8   | `https://gyblos.com/install.sh`                  | Keyword not exists (alert when missing): `#!/bin/sh`            | The public installer redirect chain reaches a shell script. Do not save the temporary signed GitHub asset URL; keep the monitor on this stable URL. |
| 9   | `https://explorer.gyblos.com/sellers`            | Keyword exists (alert when present): `Sellers and models as of` | The mainnet explorer sellers page is showing a stale discovery catalog.                                                                             |
| 10  | `https://explorer.gyblos.com`                    | Keyword exists (alert when present): `Source unavailable`       | The explorer cannot render a source-backed section at all.                                                                                          |
| 11  | `https://na2.relay.gyblos.tech/healthz`          | Keyword not exists (alert when missing): `"status":"ok"`        | The second relay's HTTPS service and certificate answer.                                                                                            |

Limits:

- The explorer stopgap uses existing public text because explorer Workers Logs
  stay off for privacy. `Sellers and models as of` appears only after the
  explorer's own staleness threshold, so this detects a sustained refresh
  failure after that threshold plus the monitor interval; it does not alert on
  every isolated `discovery run failed` line. The text is a UI contract of this
  runbook, not a machine-stable API. A freshness signal is the follow-up, not
  part of this change.
- Row 9 must watch `/sellers`: the home page never renders
  `Sellers and models as of`. UptimeRobot sends no explorer network cookie, so
  the explorer uses its default network: mainnet while `EXPLORER_MAINNET` is
  `on`. The keyword monitors therefore cover mainnet only. They do not cover
  devnet catalog staleness or devnet `Source unavailable`, and they do not cover
  the date of the network status (`as of` beside the **Not online** list).
- The relay monitors cover only HTTPS `/healthz`. They do not prove that UDP
  7842, QUIC address discovery or relayed traffic work.
- The installer check intentionally follows redirects. A failure can be in
  `gyblos.com`, `gyblos.tech`, GitHub Releases or the release asset storage.

## Worker problem-code alerts: Cloudflare Workers Logs Monitors

Use Cloudflare Workers Logs Monitors for the discovery index and collector on
both networks. Cloudflare Issues is not used: its diagnostic context can include
request data. Do not enable explorer Workers Logs for this runbook.

The first setup step is read-only: in the Cloudflare dashboard, confirm that the
account can query the Workers Logs dataset `logs.workersLogs`, inspect the
available columns and confirm that a query for one existing scheduled log line
returns rows. Do not assume the column names below until that check; use the
field names the dataset exposes in the account.

Create one threshold monitor for each Worker deployment:

| Worker                     | Alert on any of these static codes                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `gyblos-discovery`         | `DISCOVERY_HEARTBEAT_FAILED`, `DISCOVERY_NETWORK_ROLLUP_FAILED`, `DISCOVERY_GITHUB_RECHECK_FAILED` |
| `gyblos-discovery-mainnet` | the same three discovery codes                                                                     |
| `gyblos-collector`         | `COLLECTOR_AGGREGATION_FAILED`, `COLLECTOR_CHAIN_INDEX_FAILED`, `COLLECTOR_NETWORK_INVALID`        |
| `gyblos-collector-mainnet` | the same three collector codes                                                                     |

Recommended shape, adapted to the discovered schema: count matching Workers Logs
rows for that `scriptName` whose message contains one of the listed codes over a
15-minute evaluation window; execute at the fastest interval the dataset
supports; alert when the count is greater than zero; repeat at most hourly while
the condition remains active. Send to `<primary>` through the founder-chosen
channel, with `<backup>` after the acknowledgement deadline.
`COLLECTOR_CHAIN_INDEX_RUN` is a normal run line, not an alert by itself.

The conceptual query is:

```sql
SELECT COUNT(*) AS value
FROM logs.workersLogs
WHERE accountTag = '<ACCOUNT_TAG>'
  AND scriptName = '<WORKER_NAME>'
  AND timestamp >= NOW() - INTERVAL '15' MINUTE
```

Add the code filters using the discovered message or log-attribute column.
Replace the placeholders in the dashboard only, and do not write the real
account value back into this repository.

## Cron freshness limits

In short, health endpoints do not prove the crons ran. They prove that the HTTP
service and its fail-closed dependencies answer. A cron can be stopped,
repeatedly failing before it writes a problem line, or unable to write logs
while the health endpoint stays green.

The cheapest freshness evidence available today, without adding a route, is:

- Explorer: the two keyword monitors above. They are the only automated
  freshness stopgap in this launch setup.
- Collector: inspect `index.updatedAt` in `/v1/stats/chain` on the affected
  network. It moves on every chain-index run that reads the program's signature
  list, with or without new signatures, so a value more than 30 minutes old
  (answers are cached for 5) means the cron stopped, or its runs keep skipping
  or failing that read. A failure in the `follow` or `accounts` phase does not
  hold it back. Do not use the top-level `aggregatedAt` in `/v1/stats/chain`:
  that field is the request time in a window answer and the last aggregation in
  a day answer. `aggregatedAt` in `/v1/stats/network` moves only when the
  scheduled aggregation recomputes days with new receipts; a null or old value
  is normal on a quiet network and is not cron evidence.
- Discovery: compare `coveredSlots` with `expectedSlots` in
  `/v1/network/history` on the affected network. A covered slot means the index
  cron vouched for it. In a recent complete hour after its settling time,
  `coveredSlots < expectedSlots` means cron coverage is missing; equality is
  positive cron evidence, not proof that every request was served. Hours before
  heartbeat deployment can be zero, and the current incomplete hour needs the
  network-history rules in
  [discovery-index.md](discovery-index.md#network-history).

This copy-paste shell example asks devnet discovery for a whole-hour three-hour
window with hourly cuts. Replace the host for mainnet. The window parameters are
milliseconds, whole hours, in exactly this order:

```sh
end=$(( ($(date +%s) + 3599) / 3600 * 3600000 ))
start=$(( end - 10800000 ))
cut1=$(( start + 3600000 ))
cut2=$(( start + 7200000 ))
curl -sS "https://discovery.gyblos.com/v1/network/history?start=${start}&end=${end}&cuts=${cut1},${cut2}"
```

Do not add a public route for freshness in this launch stopgap. If exact cron
freshness is needed, the follow-up is a deliberate public freshness signal with
its own privacy and docs review.

## First checks after an alert

Start read-only. Do not deploy, migrate, rotate a secret, open a funded wallet,
use devnet or mainnet write paths, or enter a VPS because an alert fired; each
of those needs its own founder approval. Preserve the alert text and the times
before acknowledging or closing anything.

### Any uptime alert

1. Repeat the exact check manually and save the status, time and response body
   or error: `curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' <url>`.
2. Check whether the failure is regional or total by comparing UptimeRobot's
   locations with a second network available to the operator.
3. Check whether other Gyblos services fail at the same time. A shared failure
   suggests DNS, Cloudflare, GitHub or the operator's network before a single
   application.
4. Only then open the service-specific checks below.

### Discovery index health down

1. Compare both health endpoints. If only one network fails, work on that
   Worker, D1 database and custom domain.
2. A `503 DISCOVERY_UNAVAILABLE` means the fail-closed path: inspect the D1 and
   rate-limit bindings and the latest deployment/migration state. Do not apply a
   migration or deploy from this runbook.
3. A timeout, DNS failure or edge failure is not evidence of a D1 problem; check
   the custom domain and Cloudflare service state first.

### Metrics collector health down

1. Compare devnet and mainnet. A single-network failure points at that Worker,
   database, limiter set or custom domain.
2. A `503 COLLECTOR_UNAVAILABLE` means the fail-closed path. Inspect bindings
   and the deployed `COLLECTOR_NETWORK`; do not print RPC secrets.
3. Check recent deploys and migrations before treating it as a platform outage.

### Explorer down or stale

1. For a page outage, check whether the Worker answers at all, then its latest
   build/deploy, static assets and KV binding.
2. For `Sellers and models as of` on `/sellers`, remember that the monitor is
   mainnet-only and check the mainnet discovery index first. The explorer may be
   up while its discovery source is stale or unavailable.
3. For `Source unavailable`, determine whether the missing source is discovery,
   the collector or KV before changing anything.
4. With founder authorization, inspect the explorer scheduled run in a live,
   read-only tail for `discovery run failed` or `discovery run problems`. Do not
   enable stored explorer logs as a quick fix.

### Docs down

1. Check whether `https://docs.gyblos.com/en` fails for every locale or only one
   path.
2. Inspect the docs Worker, static asset binding and latest deploy. The docs are
   static; a missing page is different from a service outage.

### Relay health down

1. Confirm the failing relay's `/healthz`
   (`https://na1.relay.gyblos.com/healthz` or
   `https://na2.relay.gyblos.tech/healthz`) manually and check the TLS
   certificate error separately from an application error.
2. Remember the monitor's limit: it does not exercise UDP 7842. A green monitor
   does not prove QUIC relaying, and a red monitor does not prove the UDP
   listener is down.
3. Host or container checks are operational actions outside this repository;
   perform them only with explicit authorization.

### Installer check down

1. Inspect the redirect chain with `curl -sSIL https://gyblos.com/install.sh`.
   Note whether the failure is the first redirect, `gyblos.tech`, GitHub
   Releases or the signed asset host.
2. Do not monitor or publish the signed asset URL: it expires. The stable
   monitor target remains `https://gyblos.com/install.sh` with follow redirects
   enabled.
3. If the chain answers but the keyword is absent, download only the first lines
   and verify whether the release asset still begins with `#!/bin/sh`.

### Discovery Worker problem code

1. Identify the network, code and first occurrence time in Workers Logs. The
   codes are static; there should be no request, IP or claim data to copy into
   an incident note.
2. `DISCOVERY_HEARTBEAT_FAILED` or `DISCOVERY_NETWORK_ROLLUP_FAILED`: check the
   Worker cron, D1 binding and migration state, then compare `coveredSlots` with
   `expectedSlots` using the `/v1/network/history` example above.
3. `DISCOVERY_GITHUB_RECHECK_FAILED`: first check whether GitHub gist access is
   failing broadly, then the same D1/cron basics. Do not treat one unfounded or
   unverified seller claim as an outage.

### Collector Worker problem code

1. Identify the network, code, phase if present and first occurrence time.
2. `COLLECTOR_AGGREGATION_FAILED`: check the failing day names, D1 migration
   state and whether later runs repeat the same day. Rebuilding aggregates is a
   separate approved migration/operator procedure.
3. `COLLECTOR_CHAIN_INDEX_FAILED`: read the static phase and reason. Check
   `COLLECTOR_CHAIN_INDEX_RUN` lines around it and compare `index.updatedAt` in
   `/v1/stats/chain`: it stays still while the list reads fail (`gap` or
   `forward`), but keeps moving while only `follow` or `accounts` does. Do not
   use the chain response's top-level `aggregatedAt`; it is never the time the
   chain was read. Use the admin RPC probe only when already authorized; never
   print or copy an RPC URL or key.
4. `COLLECTOR_NETWORK_INVALID`: check that `COLLECTOR_NETWORK` is exactly the
   intended network for that deployment. Do not copy the incorrect value into an
   incident note.

## Dashboard setup record

When the founder chooses the channel and recipients, record privately: the
channel, whether Free or Solo was chosen, who is `<primary>` and `<backup>`, the
acknowledgement deadline, the monitor creation date and the result of the
read-only `logs.workersLogs` dataset check. The repository keeps only the roles,
placeholders and procedure above.
