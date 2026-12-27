# ADR 0025: Issue node-bound access independently of signup credits

- Status: Accepted
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

A buyer may use a free or paid offer even when their GitHub account is too new
for a signup grant. Routing each question through OAuth would disclose activity
and add a dependency on GitHub during inference. A buyer may also need to close
a channel when sign-in is unavailable.

## Decision

Issue a five-minute signed credential for the buyer node after GitHub device
authorization and rotate a separate thirty-day renewal token on each refresh. A
dedicated Worker and D1 database own authorization. They have no grant or
payment authority. The credential contains only public routing identity and
issuer, audience and time claims. The verifier checks a configured public key,
the authenticated node identity and the current time locally. The client alone
receives the numeric GitHub account ID for profile matching.

## Node control at issuance and renewal

A pending device challenge records a requested public node ID. It does not
establish ownership. Before polling GitHub or creating a buyer session, verify
an Ed25519 proof over the operation, node ID and server-generated device token.
Require a distinct proof over the current refresh token before rotation,
including for sessions created before this change. The node key already lives on
the buyer. The payer wallet and local API keys are outside this flow.

Use independent IP, verified node and GitHub account rate limits. A node
credential identifies a key the caller controlled at issuance. It does not
establish exclusive account ownership. One person can create multiple keys. The
RPC proxy can continue checking the trusted issuer and budgeting by subject. Its
bearer token does not prove possession on each RPC call.

## Consequences

- GitHub outages affect new logins. An issuer outage prevents refresh.
  Previously issued credentials have a fixed deadline, including after global
  logout.
- A successful account-wide revocation blocks future rotations of those
  sessions. Callers serialize token changes per installation. If a successful
  rotation response is lost, the user must authorize again.
- Keep local API authorization, spending limits and channel recovery separate.
  Recovery still requires its normal local authority.
- Key distribution and seller enforcement must be coordinated before activation.
  Never accept a key supplied by the presenter as a trust anchor.
