# Buyer session issuer

The buyer authentication Worker in `apps/buyer-auth` exposes a device flow
independent of [signup credits](free-credits.md). The service contract is
available for client integration. This change does not activate a hosted service
or enforce login on existing clients. See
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

The planned Worker custom domain and client origin are both
`https://auth.gyblos.com`. The checked-in route does not provision DNS. Before
enabling sign-in, verify ownership of the zone, use a dedicated GitHub OAuth App
with device flow enabled, provision the D1 binding and migration, and set the
Worker bindings above. Validate the deployment separately before shipping
matching public verification keys in `packages/config/src/buyer-auth.ts`. Never
put a private signing key or a device code into a release or a log. The empty
public key list deliberately disables sign-in in unprovisioned builds.

After initialization use `gyblos buyer login` in an interactive terminal.
Confirm the account ID when linking a profile, including its existing API keys.
The profile record is private and retains the numeric account ID after logout.
Reusing the profile with a different account fails. Use `gyblos buyer whoami` to
check access. If the proof has expired, this command contacts the issuer to
renew the session. Use `gyblos buyer logout [--all]` to suspend credentials.
Remote revocation needs a current refresh token. If confirmation fails, sign in
again before requesting global revocation. Account binding is independent of
wallet custody and channel recovery.

## Buyer runtime activation

This checkout is a pre-activation build. `BUYER_AUTH_REQUIRED` is false and
`BUYER_AUTH_KEYS` is empty. Local bearer authentication is always required. Once
the clients and issuer are ready, ship the trusted public keys together with
`BUYER_AUTH_REQUIRED` set to true. Keep it true during rotation. A required
build with an empty trust set refuses new work. Even with the flag unset, a
nonempty trust set enables enforcement.

The buyer verifies the local session before binding for inference and on HTTP
admission. Every execution slot checks again after upload or queueing. Renewal
runs in the background and an expired access proof blocks new work even during
an outage. Local logout cancels waiting requests. Dispatched work has up to 30
seconds within its existing deadline and budget. Global logout cancels work on
detection. The authenticated owner can still obtain the local policy and
reconcile the pool. The channel-close process starts with inference disabled.
Withdrawals remain independent of sign-in.
