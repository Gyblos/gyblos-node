# Buyer key evolution

**Status: exploration with recommended decisions (issue #864).** Nothing here
changes behavior. This note records how delegated keys should evolve for
sharing: a least-privilege provisioning credential, scopes and expiry,
self-service reads, budget periods and rotation. Every part keeps the buyer as
the only financial authority; nothing moves into the portal edge. It builds on
the [buyer sharing capacity](buyer-sharing-capacity.md) note and the
[buyer portal](buyer-portal.md) design.

## Today

From [buyer-api-keys.md](buyer-api-keys.md) and
`packages/protocol/src/buyer-api-keys.ts`:

- Only the owner manages keys, at `/v1/gyblos/api-keys`, with the operator token
  and the displayed buyer policy in `If-Match`. A `GET` returns the snapshot; a
  `POST` creates or revokes.
- A key summary is `id`, `name`, `limitAtomic`, `spentAtomic`, `settledAtomic`,
  `approvedAtomic`, `reservedAtomic`, `revoked`, optional `tokensIn` and
  `tokensOut`, optional immutable `expiresAt` and owner-only `digestPrefix`. The
  snapshot adds the ledger's scope (`network`, `mint`, `payer`), whether it is
  `blocked`, and the aggregate `retired` record once it is nonzero, including
  the token counters of the keys it absorbed.
- Limits are lifetime: no reset, no raise, no rename, no delete. A limit of `0`
  means free models only. Expiry is checked before a new reservation and never
  stops work already reserved.
- Revocation marks the key and aborts its active operations; its usage and
  unresolved reservations stay exact. Once a revoked key has no unresolved
  reservation it retires into the ledger aggregate and no longer occupies one of
  the 32 active slots ([capacity](buyer-sharing-capacity.md#2-key-capacity)).
- `gyblos buyer keys create`, `list` and `revoke` manage keys for a buyer
  started from the command line, through the same owner-only route.

## 1. Provisioning credential

**Problem.** Creating a key needs the operator token, which also grants status,
paid preparation, reconciliation, channel chat, seller choice and spending up to
the whole buyer policy. An automation that should only hand out keys must hold
all of that.

**Decision (recommended): a key manager credential, loopback only.**

| Property     | Design                                                                                                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shape        | A distinct prefix, `gykm_`, plus 43 base64url characters. It never matches the delegated key pattern, so the portal edge refuses it like any other non-`gyb_` credential                                   |
| Created by   | The owner only, through an owner operation that returns the secret once                                                                                                                                    |
| Stored       | The buyer keeps only its digest, in the owner-only permission ledger, never the secret                                                                                                                     |
| May          | Create keys, revoke the keys it created, and read a snapshot limited to the keys it created                                                                                                                |
| May not      | Run inference, read buyer status, prepare or reconcile payments, use channel or seller-choice routes, see the payer address, or revoke keys it did not create                                              |
| Issuance cap | Set by the owner when creating it. The sum of the limits of every key it has ever created, revoked ones included, may not exceed the cap. The sum never decreases, so revoke-and-recreate cannot exceed it |
| Policy       | Each change still carries the displayed buyer policy in `If-Match`, as owner changes do                                                                                                                    |
| Rotation     | The owner revokes a manager and creates a new one. Keys it created keep working unless the owner revokes them too; a single owner operation can revoke all keys a manager created                          |
| Where        | Loopback only, as part of the local operator API (target architecture step 7), defined in `packages/protocol` with golden vectors                                                                          |

The issuance cap is what makes the credential least-privilege: creating a key
grants spending authority, so a manager without a cap would be a second
unlimited owner.

**Remote provisioning.** There is no remote provisioning route, now or later. A
person or tool that provisions keys from elsewhere does it over a channel the
operator already controls: SSH to the buyer's host to run the CLI, or the
desktop app on the owner's machine. The portal never forwards any key management
route ([buyer portal](buyer-portal.md#routes)).

**Prerequisite.** Headless key commands with the operator token
(`gyblos buyer keys create|list|revoke`) are the first step. They close the
headless-buyer gap, and the key manager later reuses the same operations with a
narrower credential.

## 2. Scopes and expiry

| Addition             | Decision            | Where enforced             | Rationale                                                                                                                                                                                                                           |
| -------------------- | ------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expiry               | **Adopt**           | Buyer, before reservation  | A time check before any reservation cannot affect exactness. Optional `expiresAt`, fixed at creation. An expired key is refused with a new code, `BUYER_KEY_EXPIRED` (403, nothing sent). A request admitted before expiry finishes |
| Model allowlist      | **Adopt later**     | Buyer, after model routing | Only the buyer resolves which route a request names; the edge never parses bodies. Refused before quoting; `/v1/models` lists only the key's allowed models                                                                         |
| Free-only flag       | Reject              | n/a                        | A limit of `0` already means free only                                                                                                                                                                                              |
| Per-key rate limits  | Reject in the buyer | Portal edge                | Rate is traffic control, not money. The edge already limits each key's rate and concurrency ([control table](buyer-portal.md#control-table)); local clients are the owner's own. The buyer's limits stay durable and exact          |
| Request-count limits | Reject              | n/a                        | Money is the budget; a count adds a second limit with no financial meaning                                                                                                                                                          |
| Free-form metadata   | Reject              | n/a                        | `name` identifies the person; more text in the owner's ledger adds nothing to safety                                                                                                                                                |

**Expiry details.** The buyer's clock decides, read in the node layer (core
stays free of clocks). Setting a clock back extends a key; that is accepted
because the owner controls the clock and the lifetime limit still bounds
spending. An expired key with no unresolved reservation can be retired like a
revoked one ([C1](buyer-sharing-capacity.md#proposed-buyer-side-issues)).

## 3. Self-service reads

**Problem.** A key holder cannot see what is left of their key until a request
fails with `BUYER_KEY_LIMIT_REACHED`. The snapshot is owner-only.

**Decision (recommended): adopt `GET /v1/key`, served by the buyer.**

- **Authentication:** the delegated key itself, exactly as on the inference
  routes. It is the first route of a new class: authenticated by a key, about
  that key only. Everything else stays owner-or-nothing.
- **Served by the buyer**, because only the buyer has the ledger. The edge holds
  no key state and cannot derive it. The portal adds the route to its allowlist
  and to the per-key rate limit.
- **Fields:** `name`, `limitAtomic`, `spentAtomic`, `reservedAtomic`,
  `remainingAtomic` (limit minus spent minus reserved), `expiresAt` when set,
  `network` and `mint`, and `paused` (true while the ledger needs review, so a
  client can tell a pause from an exhausted key).
- **Atomic amounts are disclosed.** They describe the caller's own key, and the
  caller already sees per-request amounts in `gyblos_payment`.
- **Never disclosed:** other keys, the payer address, deposits, channel state or
  any session total.
- It costs nothing, contacts no seller, answers with `cache-control: no-store`,
  and is defined in `packages/protocol` with golden vectors.

Rejected: deriving usage at the edge (it would need a second ledger or a spend
feed, the design the portal rejects), and exposing the owner snapshot to keys
(it carries every key and the payer).

## 4. Budget periods

**Decision (recommended): reject periodic budgets for now.** Day, week or month
budgets would make spent counters reset, and the current safety model depends on
them never decreasing:

- **Rollback detection.** Monotonic totals are how the buyer can notice a
  restored older ledger; a counter that resets on schedule weakens that signal.
- **Trusted time.** A reset tied to the clock turns a clock change into new
  spending authority, not just a longer key.
- **Reservations across a boundary.** A request reserved before midnight and
  completed after it must belong to exactly one period, or two periods each
  think the other paid.
- **Settlement lag.** An interrupted request can be charged later, after
  reconciliation. Charging it to its original period can push a closed period
  over its cap after the fact; charging it to the current period charges someone
  for an old request.
- **Precedent.** A comparable portal implementation uses periodic budgets with
  holds at its edge, the second-authority design the portal rejects.

**Instead:** periodic allowances by issuance. An owner, or later an automation
holding a key manager credential, creates a key with this period's allowance and
an expiry at the end of the period, and the next period gets a new key. Expiry
(section 2), retiring settled keys (C1) and the key manager's issuance cap
(section 1) together make that sustainable without changing ledger semantics.
Periodic budgets can be reopened only with product evidence, as their own design
with a ledger-format change.

## 5. Rotation

Rotation is the supported way to change a key's allowance or replace a leaked
key. The procedure:

1. Create the new key, with an expiry if the old allowance is periodic.
2. Deliver it over a private channel. Tool configurations generated by the
   desktop app reference `GYBLOS_API_KEY`, so the client changes one environment
   variable.
3. Revoke the old key once the client has switched, or let it expire.

Behavior to keep:

- Revocation is immediate for new requests and aborts the key's active
  operations; a request that may already have been sent keeps its reservation
  until its outcome is known, and its usage stays on record.
- Revoking a key manager does not revoke the keys it created; revoking them is a
  separate, explicit owner operation.
- Rename, raise, reset and delete stay unavailable. Retirement (C1) is the only
  way a key leaves the active list, and only once it owes nothing.

## Proposed implementation issues

None is opened by this note; the founder accepts or rejects each.

| Issue | Change                                                                                   | Order                                 |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------- |
| K0    | Headless key commands `gyblos buyer keys create`, `list` and `revoke`, with `--json`     | First; independent                    |
| K1    | Key expiry and `BUYER_KEY_EXPIRED`                                                       | After K0                              |
| K2    | `GET /v1/key` self-service read, in protocol with golden vectors; portal allowlist entry | After K0                              |
| K3    | Key manager credential with issuance cap                                                 | After the local operator API (step 7) |
| K4    | Per-key model allowlist                                                                  | After K1, on product demand           |
| C1    | Retire revoked or expired keys that owe nothing (from the capacity note)                 | Before rotation is promoted           |
