# Custody models for shared buyers

**Status: exploration with a recommended decision; founder product input is
required (issue #865).** Nothing here changes behavior. The difference between
sharing access that the owner pays for and a multi-user product is custody:
whose money pays sellers. This note lays out the options, recommends one, and
records why the others are rejected, so the question stops reopening. It builds
on the [capacity](buyer-sharing-capacity.md) and
[key evolution](buyer-key-evolution.md) notes and the
[buyer gateway](buyer-gateway.md) design.

## How payment works today

- The buyer's own wallet (the payer) funds every payment channel and signs every
  voucher; vouchers are cumulative per channel
  ([payment sessions](payment-sessions.md)).
- The delegated-key ledger is bound to one scope: network, asset and payer. Keys
  spend the payer's authority up to their own limits; they never hold funds
  ([buyer API keys](buyer-api-keys.md)).
- Reconciliation, recovery and settlement checks are the payer's: they need the
  payer's channel journals and wallet ([recovery](recovery.md)).
- Receipts identify the buyer that paid; buyer data is published only as totals
  ([receipts](receipts.md)).

Antseed, the reference studied for the gateway, goes further: organizations,
workspaces with their own wallet identities inside one buyer process, budgets at
key, member and workspace levels, and top-ups that let key holders fund their
own usage. That model made its gateway a second financial authority with a spend
feed (boot identifiers, cursors, dropped-event detection, in-memory holds, a
settlement grace period). Whatever Gyblos does, the accounting stays in the
buyer.

## 1. Is there a product need?

**Founder input required.** Two sharing scenarios are expected:

- **Teammates and the owner's own agents on the owner's budget.** The current
  model covers it: one wallet, one key per person, lifetime limits, revocation.
- **External users who should pay for their own usage.** The current model does
  not cover it, by design.

The recommendation below assumes the first scenario is the product and the
second is served by the existing product instead: an external user who should
pay runs their own buyer (the desktop app, or `gyblos buyer`), funds their own
wallet and pays sellers directly. That is non-custodial already and needs no new
design.

## 2. The custody spectrum

| Option                                          | What it means                                                                                         | Decision                                                                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| (a) Owner pays                                  | Status quo: the owner's wallet pays for every key; keys are allowances                                | **Adopted** as the only custody model                                                                               |
| (b) Owner pays, with showback                   | Same custody, plus per-key usage the owner can use to settle with people outside the system           | **Adopted, lightly:** per-key totals already exist; rotating one key per person per period gives per-period figures |
| (c) Client prepays into the owner's custody     | The owner (or Gyblos) holds other people's funds and spends them for them                             | **Rejected permanently**                                                                                            |
| (d) Client pays directly through a shared buyer | Keys bound to channels funded and signed by each client's own wallet, coordinated by the shared buyer | **Not pursued.** An own RFC would be required, and the outcome already exists as "run your own buyer"               |

**Why (b) needs no new mechanism.** Each key's `spentAtomic` is exact and
durable. A key per person per period (with expiry, see
[key evolution](buyer-key-evolution.md#4-budget-periods)) yields usage per
person and per period from the existing snapshot. Settling that usage with
people is outside Gyblos.

**Why (c) is rejected.** Holding other people's money changes what the software
and the company are: a pooled wallet becomes a target, every loss becomes a
custody failure toward third parties, and holding or moving funds for others can
bring licensing obligations. None of that serves the scenarios above.

## 3. What (d) would mean, if it were ever pursued

Client-pays-directly is the only option that is both multi-user and
non-custodial. It is also the deepest change, because every payment mechanism
assumes the payer is the buyer:

- **Payment sessions.** The channel would be funded by the client's wallet, and
  every cumulative voucher would need the client's signature. Either the client
  signs each request (it must be online with its wallet, adding a round trip to
  every request, which is a remote-signer protocol with its own wire format and
  golden vectors), or the client delegates signing authority to the shared
  buyer, which is custody again in another form.
- **Reconciliation.** An uncertain request would need the client's cooperation
  and the client's channel state to resolve. The shared buyer could not
  reconcile alone, and one absent client would hold its own pause.
- **Receipts and evidence.** Receipts would name a buyer that is not the payer;
  disputes and settlement evidence would involve three parties instead of two.
- **The key ledger.** Its scope is one payer. Per-client payers mean one ledger
  scope per client, or a ledger keyed by payer, with the 32-key and reservation
  limits per scope.
- **Capacity.** Each client's channels are separate, so the shared buyer gains
  no economy of scale; it only relays.

A client that signs every request, holds its own channel and reconciles its own
outcomes is a buyer. The product already gives that person a buyer. Building (d)
would recreate it remotely at large cost. Reopening (d) requires product
evidence that running a local buyer is not acceptable for the users in question,
and then its own RFC.

## 4. Organizations, members and roles

**Decision (recommended): no organization model.** Members, invitations, roles
and per-member budgets are rejected. The realistic ceiling is several
independent keys, each named for one person, under one owner.

Where an owner needs separate budgets with separate wallets (for example,
personal and team spending), the answer is separate buyer homes, each with its
own wallet, ledger, buyer process and, when shared, its own gateway. That works
with today's design and keeps each ledger's single scope. Rejected: several
wallet identities inside one buyer process (Antseed's workspaces), which would
put multiple payers behind one ledger, one runtime lock and one review block.

## 5. Regulatory and trust boundary

**Decision (founder sign-off required): Gyblos is non-custodial.**

> No Gyblos software or service holds, pools or moves funds on behalf of another
> person. Every payment is made from the wallet of the person who runs the
> buyer, directly to the seller. An owner who shares a buyer pays for what other
> people use through it; any arrangement to be repaid is between them and
> outside Gyblos.

This applies to the buyer gateway and to any hosted gateway Gyblos or a third
party might run: whoever runs a buyer pays with their own funds. It answers the
target architecture's open question of "who holds the funds that pay sellers"
for sharing: always the buyer's owner. This note is not legal advice; any
service in which Gyblos itself would operate a shared buyer for others needs
legal review before design.

## Summary of decisions

| Question                      | Decision                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| Product need                  | Founder input; recommended: owner-pays sharing only; external payers run their own buyer |
| Custody model                 | (a) owner pays, with light showback (b)                                                  |
| Client prepay into custody    | Rejected permanently                                                                     |
| Client pays directly          | Not pursued; own RFC only with product evidence                                          |
| Organizations, members, roles | Rejected; separate buyer homes for separate budgets                                      |
| Custody boundary              | Non-custodial, stated publicly once signed off                                           |

No implementation issue follows from this note. If the founder signs off, the
non-custodial statement is added to [public decisions](public-decisions.md) in
the same PR.
