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
- `authorization: Bearer <buyer access token>`. The token is the five-minute
  credential from [buyer auth](buyer-auth.md). The Worker verifies it against
  the pinned `BUYER_AUTH_KEYS` in `@gyblos/config/buyer-auth`, never against a
  key the request supplies, and reads the buyer node ID from the verified token.
- A provider answer with HTTP 200 is returned byte for byte, including an
  upstream JSON-RPC error. Any other status is refused as
  `UPSTREAM_UNAVAILABLE`. Nothing is rewritten. The only memo is the
  `getGenesisHash` result, and only when it is the mainnet genesis hash.

| Status | `error`                | Meaning                                                      |
| ------ | ---------------------- | ------------------------------------------------------------ |
| 400    | `INVALID`              | Not JSON-RPC, an empty batch or a batch over 20 calls.       |
| 401    | `UNAUTHORIZED`         | Missing, malformed, expired or untrusted token.              |
| 403    | `METHOD_DENIED`        | A call outside the allow-list, such as `getProgramAccounts`. |
| 404    | `NOT_FOUND`            | Any other path or method.                                    |
| 413    | `INVALID`              | Body over the size limit.                                    |
| 429    | `RATE_LIMITED`         | The client IP or the buyer node is over its limit.           |
| 502    | `UPSTREAM_UNAVAILABLE` | The provider failed, answered non-2xx or was too large.      |
| 503    | `CAP_REACHED`          | The global daily call budget is used up for the UTC day.     |
| 503    | `UNAVAILABLE`          | The Worker is not configured or a dependency failed.         |

Refusals never echo the provider URL, the token or a request body. The buyer
treats every non-2xx answer as "not forwarded" and falls back to its own RPC
(ADR 0032).

## Bindings and secrets

| Name               | Kind                            | Value                                                                                                   |
| ------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `RPC_PROVIDER_URL` | Secret                          | The provider's HTTPS mainnet URL, including its key. Must start with `https://`. Never logged.          |
| `RPC_DAILY_CAP`    | Variable in `wrangler.jsonc`    | Calls allowed per UTC day, counting each batch member. Placeholder `1000000` until the founder sets it. |
| `RPC_IP_LIMITER`   | Rate-limit namespace `42621035` | 1200 requests per 60 s per client IP. Verify the namespace ID is unused before the first deploy.        |
| `RPC_NODE_LIMITER` | Rate-limit namespace `42621036` | 600 requests per 60 s per buyer node. Verify the namespace ID is unused before the first deploy.        |
| `RPC_BUDGET`       | Durable Object `RpcBudget`      | The day counter. Migration `v1` creates it as SQLite-backed.                                            |

Both rate limits count HTTP requests; a batch takes one slot and counts each
call against the daily budget. The per-node key is the token's claimed `sub`,
not a proven node. ADR 0032 lists these and the other known gaps (token replay
within five minutes, shared NAT addresses, budget taken before the provider
answers).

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

Tune `RPC_DAILY_CAP` and the rate limits from the provider's bill and the
observed traffic. Raising the cap or the limits changes the bill, so it is a
founder decision. The placeholder `1000000` does not fit the current monthly
provider budget: set the real cap from the provider plan before the first
deploy.
