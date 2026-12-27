# Buyer session issuer

The buyer authentication Worker in `apps/buyer-auth` exposes a device flow
independent of [welcome credit](free-credits.md). Both Desktop and the CLI
require GitHub sign-in before free or paid inference. Existing profiles must
link once. Third-party clients use their local API key while the buyer maintains
the session. The seller verifies the buyer node's proof locally. See
[ADR 0025](adr/0025-buyer-session-issuer.md).

## Session API

Use HTTPS POST with UTF-8 JSON and no additional fields. The request limit is
4096 bytes. Responses use `Cache-Control: no-store`. Keep all codes and tokens
out of URLs, process arguments, logs, receipts and diagnostics.

| Route                   | JSON fields                               | Result                                                                                                |
| ----------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `/v1/sessions/start`    | `buyerNodeId` (32 bytes of lowercase hex) | `deviceToken`, `userCode`, `verificationUri`, `expiresIn` and `interval`. Times are seconds.          |
| `/v1/sessions/complete` | `deviceToken`, `nodeProof`                | `status: pending` with the next `interval`, or an authorized session.                                 |
| `/v1/sessions/refresh`  | `refreshToken`, `nodeProof`               | A newly authorized session for the same node and account. Replaces the previous refresh token.        |
| `/v1/sessions/rpc`      | `refreshToken`, `nodeProof`               | `rpcToken` and `expiresAt` (milliseconds) for the [RPC proxy](rpc-proxy.md). Keeps the refresh token. |
| `/v1/credits/status`    | `refreshToken`, `nodeProof`               | Checks eligibility or returns the existing grant and balance on the bound node.                       |
| `/v1/credits/claim`     | `refreshToken`, `nodeProof`               | Claims one place on explicit request. Returns the grant, remaining value and expiry.                  |
| `/v1/sessions/logout`   | `refreshToken`, `all` (boolean)           | `revoked: true` when the current session or, with `all`, every session for this account was deleted.  |

The requested node ID is provisional until verified. For completion, refresh,
RPC tokens and both credit routes, sign the
[node proof](../packages/protocol/SPEC.md#buyer-session-node-proof) with the
local node key. Supply the signature in `nodeProof`. Keep it private like the
token. The issuer checks the node stored with that token before polling GitHub,
rotating a session, issuing an RPC token or forwarding a credit request. Never
retry unsigned. An RPC or credit request body stays valid until its refresh
token rotates or expires, so keep it as private as the refresh token.

Display the GitHub device page and user code only to the person starting login.
The service requests no scopes. Poll at the most recent advertised interval and
stop when the device code expires. GitHub approval lets the Worker read the
numeric account ID and account creation date from the authenticated profile. No
grant is claimed. The optional `AUTH_CREDITS` service binding supports
[status and explicit claims](free-credits.md#flow). The two requests use
separate route proofs. Only Claim may allocate credit. Sessions issued before
the account age migration require a new sign-in for the promotion.

Authorized sessions contain `status: authorized`, the decimal `accountId`
string, `accessToken`, `expiresAt`, `refreshToken` and `refreshExpiresAt`. Both
timestamps are UTC epoch milliseconds. Bind the local profile to the confirmed
account and never reassign a wallet on account mismatch. Use one refresh at a
time and save the rotated token atomically. The buyer checks for renewal with 60
seconds remaining. At 45 seconds the desktop reuses a fresh saved session or
waits for an ongoing rotation of the same profile. After a temporary failure,
the desktop retries after ten seconds. On resume it checks the wall clock and
renews overdue access before allowing new paid actions. An issuer rejection
requires another sign-in. A lost rotation can also require another sign-in.

The access token is a compact EdDSA JWT. Its canonical header fixes `typ` to
`gyblos-buyer+jwt` and carries the configured `kid`. The claims bind issuer
`gyblos-buyer-auth`, audience `gyblos-inference` and subject to the buyer node.
The five-minute window starts at `iat` and excludes `exp`, in Unix seconds. For
both access and RPC tokens, the verifier accepts an `iat` up to five seconds
ahead of its clock. This never extends `exp`, the desktop timer or the refresh
lifetime. Use the verifier from `@gyblos/protocol/buyer-auth` with trusted keys
and the authenticated peer ID. A credential alone does not prove control of a
node or authorize payment. Never extend a deadline to allow clock skew.

The RPC token is a second compact EdDSA JWT for the [RPC proxy](rpc-proxy.md)
only. Its header fixes `typ` to `gyblos-rpc+jwt`, and its claims bind issuer
`gyblos-buyer-auth`, audience `gyblos-rpc`, subject to the buyer node and `acct`
to the decimal GitHub account ID, with the same keys and five-minute window.
Verify it with `verifyBuyerRpcAccess` from `@gyblos/protocol/buyer-auth`. An
access token is never an RPC token and the reverse, so a seller that receives a
buyer's access token cannot use the proxy. The issuer hands one out at
`/v1/sessions/rpc` for a live refresh token and a node proof over that route,
for the session's stored node and account; it neither rotates the refresh token
nor contacts GitHub ([ADR 0032](adr/0032-gyblos-rpc-proxy.md)).

Failures return one static `error` field. `INVALID` covers malformed or
oversized requests, `DENIED` and `EXPIRED` end device login, and `UNAUTHORIZED`
requires starting over. `RATE_LIMITED` and `UNAVAILABLE` indicate a limit or
dependency failure. Do not report successful global logout until the service
acknowledges it.

A device code that GitHub reports as incorrect or consumed
(`incorrect_device_code`) ends the attempt as `EXPIRED`. A failed GitHub profile
lookup after authorization also spends the device code: the Worker closes the
challenge, so the next poll returns `UNAUTHORIZED` and the user starts over.

GitHub can throttle the device-code poll with a `429` (including a restricted
response), a `5xx`, a timeout or a network failure. The Worker answers `pending`
during COMPLETE and keeps the challenge, so the device code is not spent. The
next poll waits for GitHub's `Retry-After` when it sends one, otherwise thirty
seconds. The delay never exceeds the device-code lifetime left and the protocol
maximum interval. It is at least the advertised interval, unless less than one
interval of lifetime remains; then it is the remaining lifetime. START answers
`RATE_LIMITED` for a GitHub `429` or restricted response, and `UNAVAILABLE` for
other upstream failures.

The Worker writes one static `BUYER_AUTH_UNAVAILABLE` warning per `UNAVAILABLE`
response, with its phase and cause. Phases are `config`, `d1`, `signing`,
`github-start`, `github-poll`, `github-profile`, `credits` and `unexpected`.
Causes are the upstream status class (`4xx` or `5xx`), `status` for any other
upstream status, `network`, `timeout`, `body`, `invalid`, `error`, one of the
GitHub device error codes the Worker names, or `other`. A throttled poll or a
rate-limited START writes one `BUYER_AUTH_THROTTLED` warning with its phase and
cause: `429`, `restricted`, `5xx`, `timeout` or `network`. A failed delete of a
closed challenge writes one `BUYER_AUTH_CLEANUP` warning with phase `d1` and
cause `error`; the refusal that closed it is still the response. The records
never carry tokens, device or user codes, node or account IDs, or response
bodies. Read them with `wrangler tail` on the auth Worker. They are Cloudflare
logs, separate from the local records in [diagnostics.md](diagnostics.md).

Desktop and the CLI keep polling a pending device login through `RATE_LIMITED`,
`UNAVAILABLE`, network failures, timeouts and edge 5xx responses. The delay
doubles from the advertised interval and stops growing at 30 seconds, or at the
advertised interval when that is longer. These end the attempt at once:
`DENIED`, `EXPIRED`, `UNAUTHORIZED` and `INVALID`. An unknown or malformed
answer that reaches the status check also ends the attempt, except a `429` or a
`5xx`; an oversized, non-UTF-8 or redirected reply counts as `UNAVAILABLE` and
is retried. In the CLI, Ctrl-C ends the process at once, except at the
account-confirmation prompt, where the attempt ends after the revoke. In the
desktop app, a user cancel takes effect at once during a wait, or when the
request in flight returns. A cancel that arrives after authorization and before
the local profile write starts makes the client attempt to revoke the new
session first; a later cancel has no effect, and the sign-in then completes
unless the local write fails or is refused. A refusal after authorization, such
as an account mismatch or a declined account, makes the same attempt, a request
that can take up to 30 seconds. If that revoke fails, the attempt still ends.
The device-code deadline stops polling before the next request, but a request
already in flight can still return an authorized reply after the deadline, and
that reply is accepted. Before a code is shown, the start request is retried
through `RATE_LIMITED` and `UNAVAILABLE` up to three attempts in total, waiting
5 and then 10 seconds; a refusal that persists ends the sign-in.

## Data and operations

- D1 stores pending device codes encrypted with AES-GCM under the random device
  token held by the caller. Only its SHA-256 digest, the sealed code, node ID
  and polling metadata are persisted. Terminal polls consume the row.
- A session stores the refresh token digest, GitHub numeric account ID, account
  creation date, node ID and rolling thirty-day deadline. The scheduled job
  removes expired rows every fifteen minutes. Expiration checks also run on
  access.
- GitHub access tokens stay in memory. GitHub authorization can separately be
  revoked in GitHub settings. Independent rate limiters receive an IP-derived
  key, a verified node ID and a numeric account ID respectively. Each allows 60
  requests per minute per key and location. IP applies on every route, node on
  signed polls, refreshes and RPC token requests, and account on issuance,
  renewal and RPC tokens. Both node and account limits apply to credit requests.
  An account limit after GitHub approval consumes the completed challenge. Start
  a new login after waiting. A refusal before rotation keeps the old refresh
  token valid until its original deadline. Worker invocation logs and traces
  stay off.
- Configure an independent GitHub OAuth App with device flow enabled and
  `AUTH_GITHUB_CLIENT_ID`. Bind a dedicated D1 database as `AUTH_DB` and verify
  the `AUTH_IP_LIMITER`, `AUTH_NODE_LIMITER` and `AUTH_ACCOUNT_LIMITER`
  namespaces are distinct and available before provisioning. Set `AUTH_KEY_ID`
  to a short URL-safe identifier and provision `AUTH_SIGNING_KEY` as an Ed25519
  PKCS#8 DER secret encoded in base64. Distribute the matching raw public key as
  lowercase hex through trusted release configuration. For routine rotation
  distribute the next key first, switch the issuer, then retire the previous key
  once its credentials expire.
- Generate schema changes with `pnpm auth:db:generate --name <change>`. Use
  synthetic signers, mocked GitHub and SQLite for local validation. Provisioning
  the OAuth App, remote migrations and deployment require founder approval.

## Client rollout

The Worker serves `https://auth.gyblos.com`. Its Wrangler configuration contains
the active signing key ID and dedicated D1 binding. Configure
`AUTH_GITHUB_CLIENT_ID` as a Worker variable in Cloudflare. The public client ID
is specific to the OAuth app. Wrangler preserves it with `keep_vars`. Keep
`AUTH_SIGNING_KEY` in Cloudflare secrets. For a new deployment, verify zone
ownership, provision D1, apply the migration and enable device flow on the
dedicated OAuth App. Verify both bindings and validate the issuer before
distributing its public key.

Desktop and the CLI verify credentials with the pinned public issuer keys. Each
CLI profile is independent. Desktop uses separate proofs for each network and
requires the same account on both. Never put a private signing key or a device
code into a release or a log.

After initialization use `gyblos buyer login` in an interactive terminal.
Confirm the account ID when linking a profile, including its existing API keys.
The profile record is private and retains the numeric account ID after logout.
Reusing the profile with a different account fails. Use `gyblos buyer whoami` to
check access. If the proof has expired, this command contacts the issuer to
renew the session. Use `gyblos buyer logout [--all]` to suspend credentials.
Local logout on an unlinked profile succeeds without writing a binding or
sending a request. Remote revocation needs a current refresh token. If
confirmation fails, sign in again before requesting global revocation. Account
binding is independent of wallet custody and channel recovery.

## Buyer runtime activation

This build enables buyer and seller authentication. Distribute compatible buyers
before updating sellers. Earlier buyers cannot answer the seller's challenge.
The first quote can add one control round trip per seller. Further quotes reuse
the negotiation and verify fresh proofs locally without GitHub. An empty trust
store blocks new work. Keep local bearer authentication enabled.

At runtime the buyer verifies the local session before binding for inference and
on HTTP admission. Every execution slot checks again after upload or queueing.
Renewal runs in the background and an expired access proof blocks new work even
during an outage. Local logout cancels waiting requests. Dispatched work has up
to 30 seconds within its existing deadline and budget. Global logout cancels
work on detection. The authenticated owner can still obtain the local policy and
reconcile the pool. The channel-close process starts with inference disabled.
Withdrawals remain independent of sign-in.

## Rollout and existing sessions

Coordinate the issuer and updated CLI and desktop clients in one cutover. Old
issuers reject extra fields and updated issuers reject missing proofs. Do not
deploy the issuer until compatible clients are ready. A client update retains
the same private node key and profile. Existing refresh tokens require proof on
their next use. If already expired, sign in again. Logout and wallet recovery
remain available independently of node proof.

Previously issued access tokens expire within five minutes. Wait at least that
long after the last old issuer stops before relying on node proof for RPC
budgets. Existing database links are not retroactive proof. Exclude unverified
historical rows from attribution until their thirty-day window has drained or
verification is established separately. Node proof itself needs no database
rewrite or migration.

Apply `0001_welcome_account_age.sql` to `AUTH_DB` before deploying an issuer
that includes it. The previous issuer keeps working on the migrated database.
Deployed the other way around, sign-in and refresh answer 503 until the
migration runs, and every buyer loses access within five minutes.
