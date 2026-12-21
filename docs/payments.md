# Payments

Gyblos buyers pay sellers on Solana through x402 payment channels. Mainnet, live
since 2026-12-09 with open seller registration, uses real USDC; a seller says
`network = "mainnet"`. On the optional devnet test network they use Circle
devnet USDC, which has no market value. Each payment channel opens with 1 USDC.
For safety, 1 USDC is also the maximum for now; the buyer can lower it to 0.01
USDC. Choosing a higher amount is planned. See
[the network facts](configuration.md#network). A buyer set up with
`gyblos buyer init` pays on mainnet, and `--network devnet` sets up a test buyer
([buyer-init.md](buyer-init.md#network)); the desktop app opens on mainnet, and
the desktop network switch selects mainnet or devnet. A free offer needs no
payment at all.

This page is the contributor overview of the payment paths. To charge for an
offer as a seller operator, follow
[Get paid](https://docs.gyblos.com/en/sellers/get-paid) on the docs site. Lab
channel checks and historical evidence are in [lab/README.md](../lab/README.md).

## Payment paths

The signed quote decides the path. Both prices `"0"` means free; any positive
price means paid. The buyer's `request.max_usdc` is a spending ceiling, not a
mode switch (see [Buyer routing](payment-sessions.md#buyer-routing)).

| Path            | Who uses it                            | Channel                                      | Owner page                                 |
| --------------- | -------------------------------------- | -------------------------------------------- | ------------------------------------------ |
| Free            | Any seller and buyer                   | None: no signer, deposit or settlement       | [running-a-node.md](running-a-node.md)     |
| Payment session | Authenticated buyers of a priced offer | x402 `batch-settlement`: one deposit, reused | [payment-sessions.md](payment-sessions.md) |

The desktop and guided buyer use a payment session for priced quotes. Existing
profiles with a positive ceiling require the
[session settings](payment-sessions.md#explicit-startup-policy).

## Paid-v2 channel parameters

Every paid-v2 channel takes its token program and maximum timeout from
`UPTO_CHANNEL_SETTINGS` in `packages/config/src/solana-programs.ts`; buyer and
seller must agree on them. The withdraw delay is the payment session's
`withdrawDelaySeconds` ([payment sessions](payment-sessions.md)). The module
sits apart from `packages/config/src/network.ts` because it imports the Solana
program SDKs: `network.ts` holds plain chain facts that the metrics collector
Worker bundles without them (`tests/metrics-collector-bundle.test.ts`).

## Seller-sponsored channel transaction limits

Paid-v2 channel openings, top-ups and SDK settlement signing share
`PAYMENT_TRANSACTION_LIMITS` in `packages/config/src/payment-fees.ts`: at most
400,000 compute units, 5,000 micro-lamports per compute unit and two required
signatures. An explicit positive compute-unit limit is mandatory; duplicate,
malformed or unsupported compute-budget instructions and lookup-table messages
are refused before the seller signs. Omitting the price means zero priority fee.
Both SDK signing APIs are guarded, including the message-signing path used for
buyer-supplied opens and the transaction-signing path used for settlement. One
message is signed without these bounds: the SDK's pre-submission simulation of
open, settle and distribute, which uses the transaction maximum (1,400,000
compute units) and the all-zero placeholder blockhash. No recent blockhash or
durable nonce is zero, so that message can never be broadcast. A buyer's opening
wire is admitted only within the bounds, whatever its blockhash. Without this,
the seller could reject its own simulation before submitting the deposit on that
attempt. Confirmed chain state determines the outcome of any earlier attempt.

These are per-transaction instruction and signer-count bounds, not a total
wallet, daily SOL, token-account creation or rent budget. The priority component
is at most 2,000 lamports per guarded transaction; network base fees remain
separate. Existing SDK-generated openings and settlements fit these limits. A
recovery retains the original recorded attempt: a refusal never clears
uncertainty or rebuilds a channel. There is no per-request paid path in the
node; these limits do not change the protocol fee.

For channel settlement and refunds, see [Payment sessions](payment-sessions.md)
and [Recovery](recovery.md).

## Protocol fee

The fee is 4% (`PROTOCOL_FEE` in `packages/config/src/network.ts`). It is added
on top of the seller's net price, not taken out of it:

- The buyer sees and pays the gross price per million tokens: the net price
  times 1.04, rounded up to a whole atomic unit (`grossAtomicPerMtok` in
  `packages/protocol/src/payment-binding.ts`).
- Each charge is split on chain between the payout address and the treasury
  (`paymentSplits`). The active integer split is 9616/384, whose seller-to-fee
  ratio is `601:24` rather than the exact `25:1`; even before rounding, that
  shifts a small share from Gyblos to the seller. The program also floors each
  payout, and at most one atom of rounding dust goes to the payment program's
  own treasury. The fee Gyblos collects is therefore approximate, not exactly 4%
  of the seller's net amount.

[ADR 0009](adr/0009-exact-protocol-fee.md) records a proposed exact-collection
migration, not an approved or active rule: quantize a canonical charge to a
multiple of 26 atomic units, pay exactly `25/26` to the seller and `1/26` to
Gyblos through a dedicated splitter, and leave no payment-program residual for a
canonical charge. The active integer-basis-point program cannot represent that
ratio, so the charge rule and splitter would have to ship together in a new
payment-session wire, vector and journal migration. Existing channels keep the
approximation above until they close; never reinterpret their signed terms.
Until that migration is approved and ships, the behavior in this section remains
the active truth.

The fee treasury is chosen by network (`gyblosFeeTreasury` in
`@gyblos/config/chain`), and a network without one is refused. The devnet
treasury is a public Gyblos test wallet (`DEVNET_GYBLOS_TREASURY`); mainnet
reuses that address for now (`MAINNET_GYBLOS_TREASURY`, see
[the network facts](configuration.md#network)).

## Asset and network

- Product payments use Circle devnet USDC (`DEVNET_USDC` in
  `packages/config/src/network.ts`). `install.sh` sets up the seller with that
  mint, and `pnpm buyer:init` sets up the buyer with it. Amounts are atomic
  units of a six-decimal token, so `1000000` is 1 USDC.
- A seller with `network = "mainnet"` sells mainnet USDC only. See
  [the network facts](configuration.md#network).
- The lab gates use their own test token instead; see
  [lab/README.md](../lab/README.md).
- The x402 SDK versions and the local `@x402/svm` patch are pinned in
  `package.json` and `pnpm-workspace.yaml`.

### Local `@x402/svm` patch

[`patches/@x402__svm@2.34.0.patch`](../patches/@x402__svm@2.34.0.patch) changes
`@x402/svm` 2.34.0 in the `batch-settlement` scheme only. Defaults and the
program stay unchanged; each part applies only when Gyblos opts in:

- **Batch splits.** A channel may commit `extra.splits` at open, with the
  client's explicit `approveSplits`, so the protocol fee is split on chain. The
  facilitator derives, checks and records that distribution, and rent cleanup
  distributes by it. Upstream status: proposed in x402-foundation/x402#4166.
- **Zero first charge.** Reusable client-signed sessions open with a zero first
  charge and a zero voucher (`allowZeroFirstCharge`). Upstream status: not yet
  proposed. Related upstream issue x402-foundation/x402#4022 and draft PR
  x402-foundation/x402#4601 cover an EVM top-up of an existing channel, not this
  opening.
- **Zero-charge voucher check.** The facilitator accepts the current voucher at
  the settled watermark with a zero charge (`allowZeroChargeVoucher`). Upstream
  status: not yet proposed.

Remove each part when an `@x402/svm` release Gyblos can adopt supports it, and
remove the patch when no part remains.

A separate local `plist` patch belongs to desktop packaging and has no payment
behavior. Upstream status: dependency bumps to `plist` 5.0.1 are proposed in
electron/packager#1989 and electron/universal#248; no `electron/osx-sign`
version bump or upstream default-export compatibility proposal was found. See
[desktop.md](desktop.md#check-and-package).

## SOL and network fees

Payments are in USDC; Solana fees and rent are paid in SOL of the network:

- The seller owner pays the one-time 8004 registration, about 0.01 SOL, mostly
  rent ([identity.md](identity.md)).
- The seller fee payer, once an offer has a price, creates the payment token
  accounts and pays channel opening, settlement and distribution (see
  [Seller-sponsored channel transaction limits](#seller-sponsored-channel-transaction-limits)).
  Fund it with about 0.05 SOL; `gyblos doctor --online` flags less than 0.01
  SOL.
- A channel that finishes more than its open-slot window after it opened (about
  10 minutes, 1,500 slots) returns its rent in the same transaction. One that
  finishes inside the window keeps its rent, about 0.001 SOL, until a reclaim.
  The seller node sends that reclaim with its payments, about hourly, for
  distributed channel accounts that name its fee payer as rent payer and are
  past the window. `gyblos doctor` and `gyblos seller status` show the total
  recovered. A channel the chain refuses is tried again on the next sweep.
- The buyer pays no SOL for free models or for opening and settling a channel.
  Its wallet pays fees only for transactions it signs alone: withdrawing an
  unspent deposit (`gyblos buyer withdraw`), closing a channel on chain
  (`gyblos buyer channels close` when the seller does not answer, or the buyer's
  own close of an expired channel) and desktop recovery.

The public explanation is the docs-site page
`apps/docs/content/docs/getting-started/sol-and-fees.mdx`. Sponsoring these fees
so users need only USDC is planned, not built.

## Where the code lives

The [package table](architecture.md#packages) owns the details. In short:

- `packages/protocol`: payment ports (`PaymentClient`, `PaymentServer`), the
  payment binding (terms digest, memo, gross price, splits) and the paid and
  session wire contracts.
- `packages/x402-upto-metered`: the standalone library for channel reads and the
  payer's withdrawal; see its [README](../packages/x402-upto-metered/README.md).
- `packages/payments-upto`: payment sessions over the SDK's batch-settlement
  scheme, with their journals in each role's `payments/` directory.
- `packages/node`: opens the seller channel registry and serves paid inference
  over reusable sessions.

## Related

- [Payment sessions](payment-sessions.md)
- [Recovery and reconciliation](recovery.md)
- [Known limitations](limitations.md#payments-and-recovery)
- [Get paid](https://docs.gyblos.com/en/sellers/get-paid) (seller operators)
