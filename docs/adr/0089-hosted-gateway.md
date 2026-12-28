# ADR 0089: A hosted gateway with a dedicated buyer for each invited account

- Status: Accepted
- Date: 2026-12-26
- Owners: Gyblos maintainers

## Context

A developer with no local buyer or funded wallet needs a browser, an API key and
a way to tell whether the first request succeeded. A Worker can serve that API
and its console. The buyer also needs native Iroh, a private persistent home and
a long-lived session bound to a node. The existing GitHub issuer and free
execution protocol already enforce those constraints. The network and payment
contracts must stay the same.

## Decision

The [gateway](../gateway.md) runs an invitation-only Worker and a separate,
outbound-only buyer process per GitHub account. The account's numeric ID binds
the invitation, the private volume and the authenticated bridge. The existing
buyer login obtains a node-bound GitHub proof. Better Auth issues a browser
session only after the same account redeems a one-use device challenge. It also
issues and verifies the gateway API keys. The edge applies ownership, revocation
and request limits in D1. The browser receives a new API key once.

The host uses the buyer's free execution path with an operator list of exact
seller and model tuples. Signed zero prices are checked again before dispatch. A
separate, optional claim authorizes the existing welcome-credit protocol only
for the designated nodes. The buyer has no wallet key or funded session. Paid
network inference continues to require payment channels outside this pilot.

An explicit provider prefix routes to a connected key through a fixed HTTPS
destination. This happens in the Worker. It requires an external-enabled API key
or a deliberate choice in Playground. No fallback crosses that boundary. The
edge records timing, result and reported usage without retaining message bodies
in the application database.

## Consequences

A browser user can try a model and copy an application key without installing
anything. The operator can process conversation content, decrypt connected
provider credentials and operate the hosted buyer. Users who require a buyer on
their own device retain the desktop and CLI paths. The operator must protect
each volume, D1 and the Worker secrets separately. Losing a volume can strand a
claimed credit.

This design costs an isolated buyer per invited account. It targets a small
pilot. New sign-ins need a healthy buyer connection. After sign-in an existing
external-enabled key can still reach its connected provider during a buyer
outage. A dropped stream is reported as incomplete. The gateway does not repeat
an ambiguous request or estimate missing token usage.
