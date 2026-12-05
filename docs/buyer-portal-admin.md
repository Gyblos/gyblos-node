# Buyer portal administration

**Status: exploration with recommended decisions (issue #866).** Nothing here
changes behavior. Once a portal serves other people, its operator needs to see
who is spending what, manage keys and investigate abuse. This note decides which
administrative surface each deployment gets, what is rejected, and what
content-free evidence operators have. It also extracts the one-time setup link
as a reusable design pattern. It builds on the [buyer portal](buyer-portal.md)
design and the [key evolution](buyer-key-evolution.md) note.

## 1. What operators need first

| Need                         | Covered by                                                                                                         | Gap                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Usage per key                | Desktop **Connections**: each key's limit, spending, token counts and reservations from the buyer's owner snapshot | Headless buyers: no command (K0 in [key evolution](buyer-key-evolution.md#proposed-implementation-issues)) |
| Revoke and rotate            | Desktop **Connections → Details → Revoke key**                                                                     | Headless: K0. Rotation procedure in [key evolution](buyer-key-evolution.md#5-rotation)                     |
| Is the portal up and exposed | `gyblos buyer portal status` and the exposure report (#856); desktop Remote access (#861)                          | None once those land                                                                                       |
| Which key is misbehaving     | Portal diagnostics and the owner snapshot carry the same short key digest prefix                                   | Portal status evidence in **A2** below                                                                     |
| Spend anomalies              | Nothing proactive                                                                                                  | **A3** below                                                                                               |

Most of what an operator needs already exists in the desktop app once Remote
access ships; the rest is two small buyer and portal changes, not a console.

## 2. Where administration lives

| Option                                  | Decision                                                                                                                                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Desktop app                         | **Adopted.** The operator's machine is the console. It is already a client of the buyer and adds no attack surface                                                                                                                                        |
| (b) CLI                                 | **Adopted.** Headless and server operators use the CLI over SSH, with `--json` for agents. No new attack surface                                                                                                                                          |
| (c) Read-only HTTP status on the portal | **Rejected for now.** The portal listener faces the internet through its front; an admin route there would need authentication, sessions and an extended threat model. Status is read locally from the portal's state file and `/healthz` liveness (#843) |
| (d) Full web console                    | **Rejected.** Reopened only with product evidence, and then as its own RFC                                                                                                                                                                                |

**Decision: administration never leaves the operator's machine.** Every admin
action goes through the desktop app or the CLI on the host, over loopback, with
the operator token (or, later, the key manager credential). The portal never
forwards an admin route ([buyer portal](buyer-portal.md#routes)). An operator
who administers a remote server does it over SSH, a channel they already
control.

## 3. If an admin surface is ever exposed

Exposing any authenticated admin surface beyond loopback is out of scope for
this project and needs its own RFC, designed as carefully as the data plane. At
minimum that RFC covers:

- how the first operator credential is created (the setup link below);
- operator authentication and session discipline: idle and absolute session
  lifetimes, rotation on sign-in, a fresh sign-in for sensitive actions;
- request discipline: no CORS granted, cookie-authenticated requests require a
  custom header, bearer-authenticated requests are exempt from cookie checks;
- rate limits and lockouts on every authentication route;
- a content-free audit log of every admin action;
- an extension of the
  [threat model](buyer-portal.md#part-2-threat-model-and-abuse-controls).

A comparable portal implementation's console implements all of this; it became a
large share of the portal and the reason its edge grew into a monolith. That
cost is why the default answer is no.

## 4. Audit and abuse evidence

Evidence stays within the no-bodies, no-prompts posture: the answer is better
metadata, not content capture.

What the portal keeps, through its content-free diagnostics and in memory for
`status`:

- per key digest prefix: requests accepted, refusals by portal or buyer status
  class, rate and concurrency refusals, peak in-flight requests, first and last
  seen (implemented as process-local status evidence);
- upstream outcomes by class (completed, terminal failure, timeout), and every
  `BUYER_KEY_*` code seen (future evidence design only: the edge does not parse
  response bodies, so exact buyer-code breakdown remains undecided);
- probe and lifecycle events with their codes.

What it never keeps: bodies, prompts, output, key secrets, raw paths with query
strings, client addresses in logs, or the public URL in routine logs.
Per-address abuse (scanners, floods) is investigated in the front's own logs,
which the operator controls; the portal uses addresses only in memory for rate
limits.

To act on that evidence the operator matches its digest prefix to a key name.
**A1** adds a short digest prefix of each key to the owner snapshot (never the
full digest, never to key holders), so the desktop app and the CLI can show
which named key a portal entry refers to.

## 5. Reusable pattern: one-time setup links

Whatever is decided about consoles, any future pairing or first-credential flow
(for example, letting the desktop app take over administration of a headless
portal, or handing a recipient their key) follows this pattern:

1. **Generate** a random token of at least 32 bytes on the host.
2. **Store only its SHA-256 digest**, with an expiry of at most one hour and a
   single-use flag.
3. **Carry the token in the URL fragment** (`https://host/setup#token`), which
   browsers never send to the server, so it cannot reach server, proxy or tunnel
   logs. The page reads the fragment and submits the token in a request body.
4. **Print it only to the terminal or window that created it.** Never write it
   to a service log, diagnostic, status output or file.
5. **Compare in constant time**, against the digest.
6. **Invalidate it on first use or expiry**, whichever comes first; a used or
   expired token gives the same refusal as an unknown one.
7. **Rate-limit attempts** and record each use or refusal as a content-free
   audit event.

## Decisions

| Question                            | Decision                                                                |
| ----------------------------------- | ----------------------------------------------------------------------- |
| Admin surface, desktop deployments  | Desktop app                                                             |
| Admin surface, headless deployments | CLI on the host, over SSH when remote                                   |
| HTTP admin or status on the portal  | Rejected for now                                                        |
| Web console                         | Rejected; own RFC only with product evidence                            |
| Admin beyond loopback               | Never by default; own RFC if ever                                       |
| Abuse evidence                      | Content-free per-key metadata; per-address evidence in the front's logs |
| Setup flows                         | The one-time setup link pattern above                                   |

## Proposed implementation issues

None is opened by this note; the founder accepts or rejects each.

| Issue | Change                                                                               | Notes                                                     |
| ----- | ------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| A1    | Owner snapshot carries a short digest prefix per key; desktop and CLI show it        | Wire change in `packages/protocol`; owner-only            |
| A2    | Portal status reports the per-key counters in section 4                              | Part of the exposure report (#856) and diagnostics (#849) |
| A3    | Desktop alerts when a key passes a share of its limit or a burst of refusals appears | After desktop Remote access (#861)                        |
