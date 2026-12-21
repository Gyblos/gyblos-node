# ADR 0032: Route signed-in mainnet buyers through a Gyblos RPC proxy

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

A buyer's default mainnet RPC is the public Solana endpoint, which limits each
IP and answers HTTP 429 when a buyer goes over. The seller side already rides
out 429s (`rpc-rate-limit.ts`, PR #499), but a buyer waits up to 8 s per request
and its paid path reads the chain many times (#1379, #1467). A provider key
cannot ship in the app or the CLI, because anything shipped is public. The
founder approved a Gyblos-run proxy on 2026-12-20 as part of the latency plan
(#1471).

The buyer's configured RPC is the trust root for the failed-deposit proof and
the blockhash-expiry absence path
([ADR 0011](0011-finalized-failed-opening-proof.md)). Its URL must be `https` or
loopback ([ADR 0021](0021-rpc-url-https-or-loopback.md)). A proxy in front of a
provider becomes an operator-controlled endpoint for those reads, so routing a
buyer through it changes who answers the trust root.

## Decision

- **Worker.** `apps/rpc-proxy` (`gyblos-rpc`) serves `https://rpc.gyblos.com`
  for mainnet only. The provider URL, which contains its key, is a Worker
  secret. Devnet keeps the public devnet RPC.
- **Passthrough.** The proxy forwards JSON-RPC request bodies unchanged and
  returns an HTTP 200 provider answer unchanged, including upstream JSON-RPC
  errors. Any other provider status is refused as unavailable. It never
  computes, rewrites or caches a result, except `getGenesisHash`, which it
  memoizes per isolate only when the answer is the mainnet genesis hash, because
  that hash cannot change on the cluster.
- **Access.** Each request carries `Authorization: Bearer <buyer access token>`,
  the five-minute credential from [ADR 0025](0025-buyer-session-issuer.md). The
  Worker verifies it locally against the pinned `BUYER_AUTH_KEYS` in
  `@gyblos/config`, never against a key the request supplies. It reads the `sub`
  claim only to hand it to the protocol verifier, which rebuilds the signed
  input from it. Any other token shape is refused. A valid signature proves that
  Gyblos issued the token for that `sub`, not that the caller controls that
  node: the issuer accepts any node ID at sign-in, and the proxy has no
  transport peer to bind it to, unlike a seller
  ([buyer auth](../buyer-auth.md)).
- **Limits.** Per client IP (the rate-limit key from `@gyblos/runtime`), per
  token `sub`, and one global daily call budget. The token has no account ID, so
  the per-node limit keys on the claimed node; a per-account limit needs an
  issuer claim and is a follow-up. Both rate limits count HTTP requests, so a
  batch of up to 20 calls takes one slot; the daily budget counts each call in a
  batch.
- **Methods.** Only the read and send methods the buyer and desktop use:
  `BUYER_RECOVERY_RPC_METHODS` in `packages/payments-upto` plus `getBalance`,
  `getMultipleAccounts`, `getMinimumBalanceForRentExemption`, `getFeeForMessage`
  and `simulateTransaction`, as read by `@gyblos/identity`. `getProgramAccounts`
  is refused: it scans a program and would be the most expensive call. A buyer
  that needs it falls back to its own RPC.
- **Buyer routing.** A buyer sends a call to the proxy only when all hold: the
  RPC URL is the public mainnet default (`MAINNET_RPC_URL`, from any source),
  and a session access token is present and unexpired at dispatch. Any other RPC
  URL, from `GYBLOS_RPC_URL`, `--rpc-url` or a role, is used exactly. The
  default is matched by value, so an explicit public URL also routes through the
  proxy when signed in.
- **Fallback.** When the proxy answers with a non-2xx status, refuses the
  method, or cannot be reached, the buyer sends the same request to the public
  mainnet URL, inside the remaining deadline of the original call. A
  `sendTransaction` resend carries the same signed bytes, so the same signature
  cannot pay twice. A user-chosen URL has no fallback. A proxy answer that is
  2xx, including an upstream JSON-RPC error, is final and is not retried.
- **Privacy.** The proxy sees each request body (addresses, signatures, signed
  transactions), the client IP and the buyer node ID. It logs no bodies, no
  addresses and no keys: Worker invocation logs and traces stay off, and only
  content-free counters leave the Worker. The buyer docs state this before the
  buyer PR changes behavior.

## Consequences

- For a signed-in mainnet buyer, the proxy operator becomes the endpoint that
  answers the trust-root reads.
  [ADR 0011](0011-finalized-failed-opening-proof.md)'s residual risk, an
  endpoint that answers falsely and releases a deposit that landed, now applies
  to the Gyblos proxy for those buyers. The fallback does not remove it: a proxy
  that lies with a 2xx answer is final. A cross-check of the
  finalization-critical reads against the public RPC would close it and is a
  follow-up the founder must accept or reject before the buyer PR merges.
- Existing mainnet roles store the public URL. Under the value rule above they
  route through the proxy once signed in, without a role change. Buyers who do
  not sign in keep the public RPC unchanged.
- Buyers without a session see no change. Withdrawal and channel recovery stay
  independent of sign-in ([buyer auth](../buyer-auth.md)): without a token they
  use the public URL.
- A buyer built before this change keeps the public URL and never sends the
  token; the proxy refuses only the requests that carry no valid token.
- Rate limits and the daily cap bound the provider bill. Provider plan and key
  are a founder decision. The budget counts calls, not provider cost: methods
  such as `getTransaction`, `getSignaturesForAddress` and `simulateTransaction`
  cost more on most plans, so the cap is set from the worst case per call. The
  budget is taken before the call is forwarded, so a call the provider fails
  still counts.
- Batches give each IP up to 20 times its request limit in calls, so one
  signed-in user can use up the shared daily budget. After that every buyer gets
  `CAP_REACHED` and falls back to the public RPC until the next UTC day.
- Any signed-in user can claim any node ID at sign-in. With such a token they
  can use up another node's per-node limit, whose calls then fall back to the
  public RPC, or rotate node IDs to avoid the per-node limit. The effect is on
  availability only, because of the fallback.
- Access tokens carry the audience `gyblos-inference`, the same one sellers
  accept, and buyers send them to every seller they ask for offers. A seller,
  and anyone can register as one on mainnet, can replay a buyer's token here as
  that buyer for up to five minutes from any IP. Logout does not revoke a live
  access token. A separate audience for the proxy, or proof that the caller
  controls the node, would close this and is a follow-up for the founder.
- `sendTransaction` relays any mainnet transaction a signed-in user submits, not
  only Gyblos ones, through the Gyblos provider key, within the limits above.
- The per-IP limit is shared by every client behind one NAT or carrier-grade NAT
  address.
- The Worker and the buyer change ship as separate PRs. The buyer PR can merge
  before the Worker is deployed: until then the proxy is unreachable, so every
  routed call falls back to the public RPC.
- Deploying the Worker, setting its secret, DNS for `rpc.gyblos.com` and the
  provider plan need founder approval.
