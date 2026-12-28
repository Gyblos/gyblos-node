# Gyblos RPC proxy

`apps/rpc-proxy` (package `@gyblos/rpc-proxy`, Worker `gyblos-rpc`) serves
`https://rpc.gyblos.com/v1/mainnet`. It passes allowed Solana JSON-RPC calls
from a signed-in buyer to a mainnet provider, so the provider key stays a Worker
secret. The routing decision and its trust consequences are in
[ADR 0032](adr/0032-gyblos-rpc-proxy.md). The public contract (URL, method
allow-list, limits, codes) is `packages/config/src/rpc-proxy.ts`.

## Request contract

- `POST` with a JSON-RPC 2.0 body, read as UTF-8 JSON. The Worker does not check
  the content type. A body is at most 131072 bytes and a batch at most 20 calls.
  Every call must name an allowed method, and a body that repeats an object key
  is refused, so the method the Worker checks is the one the provider receives.
- `authorization: Bearer <RPC token>`. The RPC token is a five-minute credential
  of its own (`typ` `gyblos-rpc+jwt`, audience `gyblos-rpc`) that the issuer
  hands out at `/v1/sessions/rpc` for the session's refresh token and a node
  proof ([buyer auth](buyer-auth.md)). The access token sellers accept is
  refused. The Worker verifies the RPC token against the pinned
  `BUYER_AUTH_KEYS` in `@gyblos/config/buyer-auth`, never against a key the
  request supplies, and reads the buyer node ID and the GitHub account ID from
  the verified token.
- `sendTransaction` takes exactly one base64 transaction and an options object
  with `encoding: "base64"`. Every top-level instruction must call the payment
  channels, compute budget, memo or associated token account program, and at
  least one must call the payment channels program (a Gyblos deposit or
  withdrawal). The check covers top-level instructions only, not the programs
  those programs invoke. The transaction is at most 1232 bytes in canonical
  base64, its message is version 0 or legacy, and both must re-encode byte for
  byte. Anything else is `METHOD_DENIED`. The four program addresses live in
  `@gyblos/config/rpc-proxy`; the compute budget, memo and associated token
  account addresses are copied there rather than imported, so the Worker bundle
  does not pull in the payment SDK, and a test pins them to the SDK's own
  constants.
- A provider answer with HTTP 200 is returned byte for byte, including an
  upstream JSON-RPC error. Any other status is refused as
  `UPSTREAM_UNAVAILABLE`. Nothing is rewritten. The only memo is the
  `getGenesisHash` result, and only when it is the mainnet genesis hash.

| Status | `error`                | Meaning                                                                                                     |
| ------ | ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| 400    | `INVALID`              | Not JSON-RPC, an empty batch or a batch over 20 calls.                                                      |
| 401    | `UNAUTHORIZED`         | Missing, malformed, expired or untrusted token.                                                             |
| 403    | `METHOD_DENIED`        | A call outside the allow-list, such as `getProgramAccounts`, or a transaction that is not a Gyblos payment. |
| 404    | `NOT_FOUND`            | Any other path or method.                                                                                   |
| 413    | `INVALID`              | Body over the size limit.                                                                                   |
| 429    | `RATE_LIMITED`         | The client IP or the buyer node is over its limit.                                                          |
| 502    | `UPSTREAM_UNAVAILABLE` | The provider failed, answered non-2xx or was too large.                                                     |
| 503    | `CAP_REACHED`          | The account's daily share or the global daily budget is used up for the UTC day.                            |
| 503    | `UNAVAILABLE`          | The Worker is not configured or a dependency failed.                                                        |

Refusals never echo the provider URL, the token or a request body. The buyer
treats every non-2xx answer as "not forwarded" and falls back to its own RPC
(ADR 0032).

## Buyer routing

A signed-in mainnet buyer whose RPC URL is `MAINNET_RPC_URL` sends the reads of
its paid path through the proxy: the wallet check before a deposit, opening a
channel, the channel checks and settlement observation. The wallet balance that
the desktop app shows takes the same route, with or without paid requests: the
buyer reads it for the app (`packages/buyer/src/wallet-balance.ts`). Each
balance read is four calls, two of them genesis checks that the Worker answers
from its memo. `routedRpc` in `packages/buyer/src/rpc-route.ts` builds that
fetch once at buyer startup:

- The RPC token comes from `POST /v1/sessions/rpc` with the stored refresh token
  and a node proof. The buyer verifies it against `BUYER_AUTH_KEYS`, requires
  its own node ID and the answered expiry, and renews it in the background a
  minute before it expires. Asking for a token never delays a call: until one is
  ready, the call uses the public URL. After a failed request, and after the
  proxy answers 401 (which drops the token), the buyer waits ten seconds before
  asking again.
- A call to any other URL, a call without a token, a transaction read
  (`getTransaction`), a batch and a cancelled call do not go to the proxy. A
  non-2xx proxy answer, a network failure or a proxy that has not finished its
  answer within one second resends the same body to the public URL under the
  caller's signal; a complete 2xx answer is final. A `sendTransaction`, which no
  buyer path routes today, waits up to five seconds for the answer to start.
- After a proxy failure (no answer in time, a network error, an answer over 1
  MiB, or any refusal other than `400`, `401`, `403` and `413`) the buyer skips
  the proxy for five minutes and reads the public URL at once. Then one call
  tries the proxy, while the others keep using the public URL: an answer resumes
  routing and another failure starts the five minutes again. So a proxy that
  hangs costs one second per five minutes and process, not one wait per read. A
  `429` starts the same pause, although the Worker's own limits reset in a
  minute: those five minutes of reads count against the public RPC's limit. A
  proxy that answers slowly but within the second is not a failure. The one
  second comes from the first signed-in run: a good proxied read took about 150
  ms and a public read about 175 ms (medians), and a bad provider took 3.1 s to
  fail. Giving up early costs little, because the proxy saves rate limits, not
  time. A `sendTransaction` neither opens nor follows this pause.
  `packages/buyer/src/rpc-proxy-breaker.ts` holds it, in memory only.
- The fetch reaches the channel backend (`buyerSessionPoolChain`), the channel
  observer, the channel checks and the wallet balance reader through the
  `rpcFetch` startup option. The opening absence proof and the hints that bound
  it (`absenceRpc`), the opening reconciler, the channel refresh between
  questions (ADR 0040), withdrawal, recovery and API key charge reads keep a
  direct client on the configured URL, so no proxy answer becomes opening or
  settlement evidence (ADR 0032, Consequences).
- A failed token request and each fallback leave a content-free `debug`
  diagnostic (component `buyer-rpc-route`; see [diagnostics](diagnostics.md)).

When the proxy is unreachable, every routed call falls back to the public URL.

## Payment evidence and latency

Evidence that a payment settled or a deposit was lost always comes from the
public RPC, never from the proxy (ADR 0032). An evidence read is a transaction
read (`getTransaction`), a read of the opening absence proof, one of the two
hints that bound that proof (`getLatestBlockhash`, `getSlot`), or a read of the
channel that decides whether a recharge landed or expired. Each one made before
the answer costs one public RPC round trip that the proxy cannot shorten, except
that the two hints share one: they are sent together (ADR 0048).

`tests/lab/paid-evidence-reads.test.ts` runs the real CLI and pins these counts.
The second column counts the reads the question waits for; a background read
that happens to finish before the text is in the third:

| Case                                                                                                 | Evidence reads the question waits for      | After the answer or in the background |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------- |
| Warm question: the last answer was under 8 minutes ago in the same process                           | 0                                          | 0                                     |
| Question that opens the channel                                                                      | 3: the two hints, then the opening's proof | 0                                     |
| First question 15 s or more after the opening's proof                                                | 0                                          | 1: the opening's proof                |
| First question of a new process on an open channel: after a restart, or each `gyblos buyer chat` run | 1: the opening's proof                     | 0                                     |
| `gyblos buyer channels close`                                                                        | No question waits for it                   | 1, the transaction that closed it     |

The channel's account says whether it is closed, so a check of an open channel
reads no history beyond its opening. When the program has already deleted the
account, one check makes at most 32 reads of any kind, and a longer history
continues in the next check
([ADR 0085](adr/0085-channel-close-from-account-state.md)). The evidence reads
of one question run one after another, except the two hints. A running buyer
that already made a full check and then stays idle for over 9 minutes repeats
the check with routed reads only: it keeps the opening's proof in memory, so it
adds no evidence read. If no full check ran since the opening, that repeated
check makes the evidence read. A full check after a long answer does not count
here: it keeps its own proof, so the next full check for a question proves the
opening once more. An answer that ends more than 40 s after the last read gets
one full check in the background, also routed except for its evidence reads. The
one account read after each answer and the background check (at most one per 15
s) are routed and are not evidence. The account read that keeps the channel
check fresh between questions, at most one per 40 s until 8 minutes after the
last answer, goes straight to the public RPC and is not evidence either. On a
node that lags it can repeat every 10 s.

These cases also read evidence. They are listed from the code, not counted by
that test:

- **Before the first text:** the first question on a channel opened ahead
  (`gyblos buyer start --prepare`, or a seller picked in the desktop app) proves
  the pending opening again. A question that renews a closed channel first
  proves the old channel's opening and settlement, and then opens the new
  channel as above. If a deposit does not appear on chain, the same question
  also runs the absence proof. Choosing a seller runs the absence proof when an
  earlier opening with it is still unresolved. A full check that finds a
  distributed or deleted channel reads its settlement. A question that follows a
  paid request still unresolved first looks for that channel's settlement.
- **While a channel is recharged:** the buyer reads the channel once before it
  signs and then every few seconds until the recharge lands or expires, for up
  to 3 minutes. This runs in the background; only a question that does not fit
  in the channel waits.
- **Outside any question:** withdrawal, recovery, expired channels and API key
  charge reviews.

## Bindings and secrets

| Name                    | Kind                            | Value                                                                                          |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `RPC_PROVIDER_URL`      | Secret                          | The provider's HTTPS mainnet URL, including its key. Must start with `https://`. Never logged. |
| `RPC_DAILY_CAP`         | Variable in `wrangler.jsonc`    | Calls allowed per UTC day across all buyers: `16666`, US$0.30 at the most expensive call.      |
| `RPC_ACCOUNT_DAILY_CAP` | Variable in `wrangler.jsonc`    | Calls allowed per UTC day for one GitHub account: `2000`.                                      |
| `RPC_IP_LIMITER`        | Rate-limit namespace `42621035` | 300 calls per 60 s per client IP. Verify the namespace ID is unused before the first deploy.   |
| `RPC_NODE_LIMITER`      | Rate-limit namespace `42621036` | 120 calls per 60 s per buyer node. Verify the namespace ID is unused before the first deploy.  |
| `RPC_BUDGET`            | Durable Object `RpcBudget`      | The global and per-account day counters. Migration `v1` creates it as SQLite-backed.           |

A call object may carry only `jsonrpc`, `id`, `method` and `params`; any other
key is `INVALID`, so the provider never sees a field the proxy did not check.
Each request takes one slot from the IP limit before sign-in and one from the
node limit right after it, before the body is read. Every call counts, a batch
member as one call, against all four limits; a single `getGenesisHash` answered
from the memo takes rate-limit slots but no budget. The daily counters are taken
together in one Durable Object, so a batch either fits both the account's share
and the global budget or is refused. The budget is taken before the provider
answers, so a call the provider fails still counts. A late request stamped with
the previous UTC day is refused rather than resetting the new day's counters.
ADR 0032 lists the remaining known gaps (an RPC token is a bearer credential for
five minutes, and NAT addresses share the per-IP limit).

Invocation logs and traces stay off. The Worker writes no request bodies,
addresses, tokens, provider URLs or client IPs to any log.

## Operations (founder approval)

Provisioning the provider plan and key, setting `RPC_PROVIDER_URL`, DNS for
`rpc.gyblos.com`, the first `wrangler deploy` and any later deployment need
founder approval. The Worker builds with `pnpm workers:check`. Local checks use
only the proxy tests and the typecheck:

```sh
node --import tsx --test tests/rpc-proxy-*.test.ts tests/worker-entrypoints.test.ts tests/worker-observability.test.ts
pnpm typecheck
pnpm workers:check
```

`RPC_DAILY_CAP` comes from a provider budget of about US$0.30 a day: at US$0.45
per million compute units and 40 units for `getTransaction` or
`getSignaturesForAddress`, one call costs at most US$0.000018. Tune the caps and
the rate limits from the provider's bill and the observed traffic. Raising them
changes the bill, so it is a founder decision. The founder sets the provider key
secret.

### Before the first deploy

A signed-in buyer accepts any 2xx answer from `rpc.gyblos.com` as final. A
placeholder page there would break its paid reads with no fallback, while an
unreachable proxy or a non-2xx answer only sends the read to the public RPC. So
nothing but this Worker may ever answer on that name.

1. Create no DNS record for `rpc.gyblos.com`. The Worker's custom domain creates
   the record and its certificate on the first deploy. Check that none exists;
   the output must be empty, and the zone's DNS page must show no record or
   wildcard that covers the name:

   ```sh
   dig +short rpc.gyblos.com A
   dig +short rpc.gyblos.com AAAA
   ```

2. Check that no other Worker in the Cloudflare account uses the rate-limit
   namespaces `42621035` and `42621036`.
3. Check that the issuer serves RPC tokens. This request carries a refresh token
   that does not exist, so `401` means the route is deployed and `400` means it
   is not; deploy `apps/buyer-auth` first in that case
   ([buyer auth](buyer-auth.md)):

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://auth.gyblos.com/v1/sessions/rpc \
     -H 'content-type: application/json' \
     -d "{\"refreshToken\":\"$(printf '%064d' 0)\",\"nodeProof\":\"$(printf '%0128d' 0)\"}"
   ```

### Deploy

Run every step from a clean checkout of a merged commit whose CI is green, with
Cloudflare credentials for the Gyblos account:

```sh
cd apps/rpc-proxy
unset CLOUDFLARE_ENV CI
```

1. With the founder's approval for this deploy, deploy without the secret, in an
   interactive terminal. There Wrangler asks before it replaces a DNS record or
   another Worker's domain: type `n` and stop, since Enter means yes. Without a
   terminal, or with `CI` set, it replaces them silently.

   ```sh
   pnpm exec wrangler deploy
   ```

2. Check that the Worker answers and refuses. The first line must be `503` (no
   provider yet) and the second `404`. Until the certificate is issued `curl`
   prints `000`; buyers use the public RPC meanwhile:

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://rpc.gyblos.com/v1/mainnet
   curl -s -o /dev/null -w '%{http_code}\n' https://rpc.gyblos.com/
   ```

3. The founder checks the provider before any buyer uses it. The proxy passes a
   provider answer on unchanged and the buyer takes it as final, so a URL for
   another cluster, or a plan that refuses a method, would break signed-in paid
   reads with no fallback. Run this line alone, paste the provider URL and press
   Enter. The URL is not shown, and it does not enter the shell history or the
   process list:

   ```sh
   read -rs RPC_URL
   ```

   Then run the check:

   ```sh
   ask() {
     printf 'url = "%s"\n' "$RPC_URL" | curl -s --config - \
       -H 'content-type: application/json' \
       -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"
   }
   check() { ask "$1" "$2" | grep -q "$3" && echo "$1 ok" || echo "$1 FAILED"; }
   ADDRESS=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v
   check getGenesisHash '[]' 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d
   check getEpochInfo '[]' '"result"'
   check getSlot '[]' '"result"'
   check getLatestBlockhash '[]' '"result"'
   check getFirstAvailableBlock '[]' '"result"'
   check minimumLedgerSlot '[]' '"result"'
   check getAccountInfo "[\"$ADDRESS\",{\"encoding\":\"jsonParsed\"}]" '"result"'
   check getSignaturesForAddress "[\"$ADDRESS\",{\"limit\":1}]" '"result"'
   unset RPC_URL
   ```

   Every line must end in `ok`. Otherwise stop here: without the secret, buyers
   keep using the public RPC.

4. The founder sets the secret `RPC_PROVIDER_URL` and pastes its value at the
   prompt, never as an argument. Setting it deploys a new version at once, and
   signed-in buyers start using the proxy:

   ```sh
   pnpm exec wrangler secret put RPC_PROVIDER_URL
   ```

5. Repeat the checks of step 2. The first line must now be `401` (no token) and
   the second still `404`. A 2xx on either is a failure: roll back.
6. With the founder's approval for a paid question, ask one from a signed-in
   mainnet buyer that uses the default RPC URL and has `level = "debug"` under
   `[diagnostics]`. The provider's dashboard must show the calls, and this must
   list no `BUYER_RPC_PROXY_REFUSED` or `BUYER_RPC_PROXY_UNREACHABLE` for that
   question:

   ```sh
   gyblos logs --role buyer --json --component buyer-rpc-route
   ```

Later deploys repeat steps 1, 5 and 6; a deploy keeps the secret. A new provider
URL or plan repeats steps 3 to 6.

### Roll back

Every rollback must leave the proxy unreachable or answering non-2xx. Never
point `rpc.gyblos.com` at a page.

- **Stop using the proxy, fastest.** Delete the secret. The Worker answers `503`
  and every routed read falls back to the public RPC, at the cost of one refused
  call per buyer process every five minutes:

  ```sh
  pnpm exec wrangler secret delete RPC_PROVIDER_URL
  ```

- **Return to an earlier version.** List the versions, then roll back. Wrangler
  asks for confirmation when a secret changed since that version. Cloudflare
  refuses a rollback across a Durable Object migration:

  ```sh
  pnpm exec wrangler deployments list
  pnpm exec wrangler rollback <version-id>
  ```

- **Take the name down.** Remove the custom domain in the Worker's **Settings >
  Domains & Routes**. The name stops resolving and buyers use the public RPC.
  The next `wrangler deploy` adds it again.

After any rollback, repeat the checks of step 2 of the deploy: `503`, `401` or
`000` on the first line is safe, a 2xx is not. A proxy that hangs is the slowest
failure, since a buyer waits one second for it every five minutes, so delete the
secret first and investigate afterwards. If the provider key leaked, the founder
also revokes it at the provider.
