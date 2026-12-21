# Buyer session issuer

The buyer authentication Worker in `apps/buyer-auth` exposes a device flow
independent of [signup credits](free-credits.md). Both Desktop and the CLI
require GitHub sign-in before free or paid inference. Existing profiles must
link once. Third-party clients use their local API key while the buyer maintains
the session. The seller verifies the buyer node's proof locally. See
[ADR 0025](adr/0025-buyer-session-issuer.md).

## Session API

Use HTTPS POST with UTF-8 JSON and no additional fields. The request limit is
4096 bytes. Responses use `Cache-Control: no-store`. Keep all codes and tokens
out of URLs, process arguments, logs, receipts and diagnostics.

| Route                   | JSON fields                               | Result                                                                                               |
| ----------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `/v1/sessions/start`    | `buyerNodeId` (32 bytes of lowercase hex) | `deviceToken`, `userCode`, `verificationUri`, `expiresIn` and `interval`. Times are seconds.         |
| `/v1/sessions/complete` | `deviceToken`                             | `status: pending` with the next `interval`, or an authorized session.                                |
| `/v1/sessions/refresh`  | `refreshToken`                            | A newly authorized session for the same node and account. Replaces the previous refresh token.       |
| `/v1/sessions/logout`   | `refreshToken`, `all` (boolean)           | `revoked: true` when the current session or, with `all`, every session for this account was deleted. |

Display the GitHub device page and user code only to the person starting login.
The service requests no scopes. Poll at the most recent advertised interval and
stop when the device code expires. GitHub approval lets the Worker read the
numeric account ID from the authenticated profile. No grant is claimed.

Authorized sessions contain `status: authorized`, the decimal `accountId`
string, `accessToken`, `expiresAt`, `refreshToken` and `refreshExpiresAt`. Both
timestamps are UTC epoch milliseconds. Bind the local profile to the confirmed
account and never reassign a wallet on account mismatch. Use one refresh at a
time and save the rotated token atomically. A lost rotation can require another
sign-in.

The access token is a compact EdDSA JWT. Its canonical header fixes `typ` to
`gyblos-buyer+jwt` and carries the configured `kid`. The claims bind issuer
`gyblos-buyer-auth`, audience `gyblos-inference` and subject to the buyer node.
The five-minute window starts at `iat` and excludes `exp`, in Unix seconds. Use
the verifier from `@gyblos/protocol/buyer-auth` with trusted keys and the
authenticated peer ID. A credential alone does not prove control of a node or
authorize payment. Never extend a deadline to allow clock skew.

The RPC token is a second compact EdDSA JWT for the [RPC proxy](rpc-proxy.md)
only. Its header fixes `typ` to `gyblos-rpc+jwt`, and its claims bind issuer
`gyblos-buyer-auth`, audience `gyblos-rpc`, subject to the buyer node and `acct`
to the decimal GitHub account ID, with the same keys and five-minute window.
Verify it with `verifyBuyerRpcAccess` from `@gyblos/protocol/buyer-auth`. An
access token is never an RPC token and the reverse, so a seller that receives a
buyer's access token cannot use the proxy. The issuer route that hands out RPC
tokens is not deployed yet ([ADR 0032](adr/0032-gyblos-rpc-proxy.md)).

Failures return one static `error` field. `INVALID` covers malformed or
oversized requests, `DENIED` and `EXPIRED` end device login, and `UNAUTHORIZED`
requires starting over. `RATE_LIMITED` and `UNAVAILABLE` indicate a limit or
dependency failure. Do not report successful global logout until the service
acknowledges it.

## Data and operations

- D1 stores pending device codes encrypted with AES-GCM under the random device
  token held by the caller. Only its SHA-256 digest, the sealed code, node ID
  and polling metadata are persisted. Terminal polls consume the row.
- A session stores the refresh token digest, GitHub numeric account ID, node ID
  and rolling thirty-day deadline. The scheduled job removes expired rows every
  fifteen minutes. Expiration checks also run on access.
- GitHub access tokens stay in memory. GitHub authorization can separately be
  revoked in GitHub settings. The rate limiter receives an IP-derived key.
  Worker invocation logs and traces stay off.
- Configure an independent GitHub OAuth App with device flow enabled and
  `AUTH_GITHUB_CLIENT_ID`. Bind a dedicated D1 database as `AUTH_DB` and verify
  the `AUTH_IP_LIMITER` namespace is unused before provisioning. Set
  `AUTH_KEY_ID` to a short URL-safe identifier and provision `AUTH_SIGNING_KEY`
  as an Ed25519 PKCS#8 DER secret encoded in base64. Distribute the matching raw
  public key as lowercase hex through trusted release configuration. For routine
  rotation distribute the next key first, switch the issuer, then retire the
  previous key once its credentials expire.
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
