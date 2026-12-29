# ADR 0100: Consented gateway analytics and private source reports

- Status: Proposed
- Date: 2026-12-28
- Owners: Gyblos maintainers

## Context

A browser sees intent. The gateway can verify a login, a committed key, a
terminal request and a posted credit. Free Credits owns reservations and
reported use. A shared buyer can serve many people, while a person can have
several sessions and keys. Joining on a node would misattribute purchases.
Readers need aggregate evidence across these boundaries without database,
credential or payment authority.

## Decision

Use a private analytics Worker for consented product events and named, read-only
service bindings for aggregate operational reports from each owner.

Keep the product store independent from request history and revenue records. The
SDK bounds and validates events. The gateway assigns a random reference to a
consenting participant and rechecks committed state during scheduled delivery.
The analytics store rejects replays after withdrawal while an old event could
still be accepted. A fresh consent has a new identity. Preserve financial data
under its own controls.

Separate account enrollment from permission to add a browser. Bind the latter to
the displayed membership and require it to exist at the write. A membership can
be withdrawn and replaced while an old tab is still open. A shared browser
cookie can also change during sign-in. For new enrollment, require the choice
displayed at sign-in and the same live visit on an unfinished attempt. A failed
match must leave authentication available.

A separate flow cookie alone cannot establish which sign-in finished. One
response can update authentication while leaving another response's analytics
cookie in place. Compute a private attempt reference from the method, random
flow reference and the original challenge. Perform the match at the gateway,
outside authentication. Keep the challenge out of analytics storage and keep
analytics references out of credentials, OAuth state and callback URLs. Bind
browser events to the displayed visit as well. A change in a shared cookie must
never transfer pending clicks to the new visit.

Bind an anonymous withdrawal to the choice displayed in that tab. Verify the
current session as well if the visit has since been linked. An erasure queue
entry can disappear as soon as it is delivered. It cannot prevent a delayed
sign-in on another device from creating a new membership. Keep the latest
account withdrawal time at the gateway for the lifetime of an anonymous choice
and enforce it within each transaction that links a login or enables sharing.
Use the time the gateway received the choice so an outstanding validation or
write cannot restore an earlier preference. Expire it alongside those choices.
This record stays out of the analytics store and reports.

The dashboard admits only an authorized operator and reads aggregate results
after an audit write. Require ten distinct eligible accounts in each segment.
Use the consented population for journeys. Use the authoritative, separately
labeled operational population for financial and route totals. An authorized
amount is evidence about one request and cannot establish final settlement.

Allow a separate, disabled-by-default service binding between Gateway and Free
Credits to measure welcome credit conversion. Both already verify a numeric
GitHub identity. For a bounded, consenting signup cohort, compute a different
reference per read from that identity and a fresh random nonce. Free Credits can
match its own records. It returns only eligible group totals. Neither the
dashboard nor the product database receives this roster. Do not persist or log
the request. The references are pseudonymous and the recipient is trusted. The
public collector and shared buyer identity play no role in this join.

Prepare expensive completed-day reports in the owning D1 database for large
windows. Bound their age, restrict the reader to the same period and policy, and
invalidate prepared rows in the erasure transaction. Reserve the due periods
together in each store before computing the shared previous-day metrics. Update
them in one transaction. A unique preparation lease prevents a finishing writer
from reinstating a deleted result. Retain the audit write on every operator
read. Compute balance, queue, live checkout and reconciliation facts through
their existing owner paths. This limits work on the read path while adding
bounded storage and background database work.

The private benchmark accepts explicitly supplied records and verifies the two
signatures on a direct paid receipt and the channel voucher. A Gateway batch
authorizes a cumulative sum. Its individual lines require separate matching
against the manifest, rate schedule and captured usage. For managed Iroh,
require an explicit buyer association between the Gateway capture and the signed
request. Absent associations preclude attribution. Treat each increase in the
watermark as authorized only once. Reconcile finalized settlement and actual
recipient movements independently. Permit an aggregate statement only through a
trusted read binding, scoped to the same captured set and accounting day. Keep
direct evidence, node identifiers and vouchers out of both the operator
interface and product events.

## Consequences

Reporting failure cannot authorize an inference or change a charge. Missing
evidence suppresses the relevant metric. No live data collection, remote
migration, binding or deployment follows from this record. The private pilot
requires explicit operator configuration and disclosure. Aggregate thresholds
reduce small-group exposure but cannot guarantee anonymity. New populations,
larger joins, new event properties and settled financial reporting require a
fresh review of authority, costs and coverage.

See the
[measurement contracts and verification plan](../gateway-analytics-plan.md).
