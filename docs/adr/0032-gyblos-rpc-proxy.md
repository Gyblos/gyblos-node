# ADR 0032: Route signed-in mainnet buyers through a Gyblos RPC proxy

- Status: Accepted
- Date: 2026-12-20, amended 2026-12-21 and 2026-12-22
- Owners: Gyblos maintainers
- Amended by: [ADR 0085](0085-channel-close-from-account-state.md), for when an
  account state counts as evidence.

## Context

A buyer's default mainnet RPC is the public Solana endpoint, which limits each
IP and answers HTTP 429 when a buyer goes over. The seller side already rides
out 429s (`rpc-rate-limit.ts`), but a buyer waits up to 8 s per request and its
paid path reads the chain many times (#1379, #1461). A provider key cannot ship
in the app or the CLI, because anything shipped is public. The founder approved
a Gyblos-run proxy on 2026-12-20 as part of the latency plan (#1471).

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
- **Access.** Each request carries `Authorization: Bearer <RPC token>`. The RPC
  token is its own five-minute credential, separate from the access token
  sellers accept ([ADR 0025](0025-buyer-session-issuer.md)): header `typ`
  `gyblos-rpc+jwt`, claims `aud` `gyblos-rpc`, `iss` `gyblos-buyer-auth`, `iat`,
  `exp`, `sub` (the buyer node) and `acct` (the session's GitHub account ID),
  signed by the same issuer keys. The issuer hands it out at
  `POST /v1/sessions/rpc` only in exchange for the session's live refresh token
  and a node proof over that route, the same kind of proof sign-in and renewal
  require, signed for its own route (#1498), and takes the node and account from
  the stored session, never from the request. The refresh token never leaves the
  buyer and the issuer, so a seller that holds a buyer's access token cannot
  obtain an RPC token. The Worker verifies the RPC token locally against the
  pinned `BUYER_AUTH_KEYS` in `@gyblos/config`, never against a key the request
  supplies, and refuses an access token; a seller's verifier refuses an RPC
  token, because the two differ in `typ` and `aud`. The session response and the
  access token do not change, so deployed clients and sellers keep working.
- **Limits.** Every forwarded call counts, a batch member as one call, against
  four limits: per client IP (the rate-limit key from `@gyblos/runtime`) and per
  buyer node, both per minute, and per account and one global budget, both per
  UTC day. The daily counters live in one Durable Object, which takes a batch
  against both at once or refuses it. Rotating node IDs inside one account
  therefore gains nothing, and the issuer limits sign-ins, renewals and RPC
  tokens per account (#1498). A single `getGenesisHash` answered from the memo
  takes rate-limit slots but no budget, because it never reaches the provider. A
  call object with a key beyond `jsonrpc`, `id`, `method` and `params` is
  refused, because the proxy forwards the body it checked and a provider might
  read a key the proxy ignored (`Method`, `PARAMS`).
- **Methods.** Only the read and send methods the buyer and desktop use:
  `BUYER_RECOVERY_RPC_METHODS` in `packages/payments-upto` plus `getBalance`,
  `getMultipleAccounts`, `getMinimumBalanceForRentExemption`, `getFeeForMessage`
  and `simulateTransaction`, as read by `@gyblos/identity`. `getProgramAccounts`
  is refused: it scans a program and would be the most expensive call. A buyer
  that needs it falls back to its own RPC.
- **Payment transactions only.** `sendTransaction` must carry one base64
  transaction. Every top-level instruction must call the payment channels
  program, the compute budget, memo or associated token account program, and at
  least one must call the payment channels program; those are exactly the
  top-level programs a Gyblos deposit and withdrawal use. The check does not
  follow the programs those programs invoke, and the base64 must be canonical.
  Invoked programs come from the message's static accounts, which a lookup table
  cannot change. Any other transaction is refused as a denied method, and the
  buyer falls back to the public RPC.
- **Buyer routing.** A buyer sends a call to the proxy only when all hold: the
  RPC URL is the public mainnet default (`MAINNET_RPC_URL`, from any source),
  and an RPC token from the issuer is present and unexpired at dispatch. Any
  other RPC URL, from `GYBLOS_RPC_URL`, `--rpc-url` or a role, is used exactly.
  The default is matched by value, so an explicit public URL also routes through
  the proxy when signed in. Only the reads of the paid path go through it: the
  wallet check before a deposit, opening a channel, the channel checks and
  settlement observation. Even there, a transaction read (`getTransaction`) and
  a batch always go to the configured URL. The opening absence proof and the
  hints that bound it, the opening reconciler, the channel refresh between
  questions ([ADR 0040](0040-warm-paid-requests-without-chain-reads.md)),
  withdrawal and recovery read the configured URL directly, so they never use
  the proxy. The buyer composes this once at startup (`routedRpc` in
  `packages/buyer/src/rpc-route.ts`) and passes the fetch down; the channel
  backend takes it beside a separate direct client for the absence proof and its
  hints (`absenceRpc` in `openBatchBuyerBackend`). Asking for an RPC token never
  delays a call: until one is ready, and while a refused token backs off, calls
  use the configured URL.
- **Fallback.** When the proxy answers with a non-2xx status, refuses the
  method, or cannot be reached, the buyer sends the same request to the public
  mainnet URL, inside the remaining deadline of the original call. A
  `sendTransaction` resend carries the same signed bytes, so the same signature
  cannot pay twice. A user-chosen URL has no fallback. A read waits at most one
  second for the proxy, and after a proxy failure the buyer skips the proxy for
  five minutes, then lets one call try it again ([details](../rpc-proxy.md)):
  the first live run showed that the proxy saves rate limits, not time, and that
  a slow provider delayed every read. A proxy answer that is 2xx, including an
  upstream JSON-RPC error, is final and is not retried.
- **Privacy.** The proxy sees each request body (addresses, signatures, signed
  transactions), the client IP, the buyer node ID and the GitHub account ID in
  the RPC token. It logs no bodies, no addresses and no keys: Worker invocation
  logs and traces stay off, and only content-free counters leave the Worker. The
  buyer docs state this before the buyer PR changes behavior.

## Consequences

- For a signed-in mainnet buyer, the proxy operator answers the paid path's
  status reads. [ADR 0011](0011-finalized-failed-opening-proof.md)'s residual
  risk, an endpoint that answers falsely and releases a deposit that landed,
  would apply to the proxy if it answered evidence, and the fallback would not
  remove it: a proxy that lies with a 2xx answer is final. The buyer therefore
  never lets a proxy answer become evidence. The opening absence proof and the
  hints that bound it (blockhash, slot, last valid block height) come from a
  direct client on the configured URL. So do the reads that decide whether a
  recharge landed or expired ([ADR 0065](0065-recharge-an-open-channel.md)).
  Every transaction read, which carries the content of every opening and
  settlement proof, bypasses the proxy. What the proxy still answers (account
  state, signature lists, slots, the genesis hash) can hide or delay evidence
  but cannot supply it: a made-up signature finds no transaction on the
  configured URL, and an account state alone never closes, releases or proves a
  channel. A lying proxy can delay a paid request, leave a channel's status
  unverified, or make the buyer retire a channel early (the buyer opens another
  and recovers the first by withdrawal after expiry); it cannot make the buyer
  record a landed deposit as absent or a settlement that did not happen.
- The founder accepted this on 2026-12-21, replacing the call-by-call
  cross-check first required: evidence that a payment settled or a deposit was
  lost always comes from the public RPC and never from the proxy. Comparing the
  two endpoints' answers call by call fails whenever they stand at different
  slots, which is nearly always for `getSlot`, `isBlockhashValid` and
  `getSignaturesForAddress`, so such a comparison would leave every lost deposit
  unproven. Reading the evidence from the configured URL alone keeps exactly the
  trust root it had before this ADR.
- Existing mainnet roles store the public URL. Under the value rule above they
  route through the proxy once signed in, without a role change. Buyers who do
  not sign in keep the public RPC unchanged.
- Buyers without a session see no change. Withdrawal and channel recovery stay
  independent of sign-in ([buyer auth](../buyer-auth.md)) and always use the
  configured URL.
- A buyer built before this change keeps the public URL and never sends the
  token; the proxy refuses only the requests that carry no valid token.
- The limits bound the provider bill. The budgets count calls, not provider
  cost, so they are set from the most expensive allowed call. The budget is
  taken before the call is forwarded, so a call the provider fails still counts.
- When an account or the global budget is used up, the proxy refuses with
  `CAP_REACHED` and the buyer falls back to the public RPC until the next UTC
  day. One account can use at most its own daily share, but about nine accounts
  together can use up the global budget. The bill stays at the cap; every buyer
  then uses the public RPC until the next UTC day.
- An RPC token is a bearer credential for its five-minute life. Only the buyer
  and the proxy see it. Logout stops new RPC tokens but does not revoke a live
  one.
- The node proof has no time or nonce and the RPC route keeps the refresh token,
  so a captured RPC request body can mint RPC tokens until that refresh token
  rotates or expires (up to thirty days for an idle buyer). It is as sensitive
  as the refresh token it carries; logout ends it.
- `simulateTransaction` accepts any transaction: it relays nothing and costs no
  more than a send.
- The per-IP limit is shared by every client behind one NAT or carrier-grade NAT
  address.
- The buyer must ask the issuer for an RPC token, one more request every five
  minutes while it uses the proxy. A buyer that cannot get one uses the public
  RPC.
- The Worker and the buyer change ship as separate PRs. The buyer PR can merge
  before the Worker is deployed: until then the proxy is unreachable, so every
  routed call falls back to the public RPC.
- Deploying the Worker, setting its secret, DNS for `rpc.gyblos.com` and the
  provider plan need founder approval.

## Amendment 2026-12-21

The founder accepted the open items: protecting the finalization-critical reads
from the proxy (evidence that a payment settled or a deposit was lost always
comes from the public RPC, which replaces the call-by-call cross-check; see
Consequences), automatic routing of signed-in buyers with fallback, the domain
`rpc.gyblos.com`, and a provider budget of about US$0.30 a day. At US$0.45 per
million compute units and 40 units for the most expensive allowed call
(`getTransaction`, `getSignaturesForAddress`), one call costs at most
US$0.000018, so `RPC_DAILY_CAP` is 16666 calls. The founder also required the
abuse controls above before the first deploy: the separate RPC token, every
batch call counted against every limit, a daily limit per account and the
payment-transaction rule for `sendTransaction`. The starting values are 300
calls a minute per IP, 120 a minute per node and 2000 a day per account; the
founder tunes them from observed traffic.

The founder's condition on the evidence rule is that its latency is checked
afterwards.
[The RPC proxy document](../rpc-proxy.md#payment-evidence-and-latency) lists
every evidence read and whether an answer waits for it, and
`tests/lab/paid-evidence-reads.test.ts` holds the counts it gives.

## Amendment 2026-12-22

The desktop wallet balance also goes through the proxy (#1608). The desktop main
process read it straight from the public RPC, so a rate limit there left a
signed-in user with an unknown balance while paid questions still worked. The
buyer process now reads the balance with the fetch of its paid path and serves
it to the desktop on its owner-only local API (`GET /v1/gyblos/balance`), so one
process holds the RPC token and the pause after a proxy failure. The desktop
reads the configured RPC itself only when the buyer does not answer; it waits as
long as the buyer's slowest read may take, so a slow RPC is not read twice.

This balance is shown to the user and decides whether the desktop lets the user
pick or ask a paid seller; it is not payment evidence: the buyer's own check
before a deposit, settlement and lost-deposit evidence keep the rules above. The
proxy now also sees the wallet address of a signed-in desktop user who has not
paid for a request, and each balance read takes two calls from the daily
budgets.
