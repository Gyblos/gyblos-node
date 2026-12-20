# ADR 0009: Exact protocol fee collection requires a quantized charge and splitter

- Status: Proposed; founder approval is required before implementation
- Date: 2026-12-11
- Owners: Gyblos maintainers

## Context

The confirmed product fee is 4% added to the seller's net price. If the seller's
net amount is `N`, the buyer's total is `1.04 × N`, so the seller and Gyblos
shares of an exact charge are `25/26` and `1/26`. USDC amounts move in
indivisible atomic units, so an exact rule must also say how fractional atoms
are rounded. The founder decision that confirms the 4% seller-net fee explicitly
leaves atomic rounding and exact collection unapproved; this ADR is therefore a
migration proposal, not an approved product decision.

The active payment-channels program distributes a charge by integer basis points
summing to 10,000 and floors each payout. No pair of integer basis points can
represent `25/26` and `1/26`, because 10,000 is not divisible by 26. The current
9616/384 split reduces to `601/625` and `24/625`, a seller-to-fee ratio of
`601:24` rather than the exact `25:1`. Even before floor dust, that ratio pays
the seller slightly more and Gyblos slightly less than exact seller-net 4%
collection. Flooring the two payouts can additionally leave at most one atom of
a charge as payment-program treasury dust. The external program is
`CHANNEL_PROGRAM` (`CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX`); its network
treasury owners are `DEVNET_TREASURY_OWNER`
(`4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap`) and `MAINNET_TREASURY_OWNER`
(`Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP`), distinct from the Gyblos fee
treasury.

Issue #1111 says exact collection remains unmet before mainnet. The founder's
2026-11-15 decision accepted the 9616/384 approximation for the devnet beta only
and kept exact collection unmet before mainnet. The
[public seller documentation](../../apps/docs/content/docs/sellers/get-paid.mdx)
now describes paid mainnet channels, but no later decision reviewed for this ADR
accepts the approximation on mainnet or retires the exact-collection gate. This
ADR does not resolve that launch-policy conflict; it records the technical
migration proposal and the decision points that need explicit approval.

## Proposed decision

Keep the confirmed seller-net economics. The exact migration proposal uses these
atomic rounding semantics:

1. The seller still configures a net list price per million tokens. The
   buyer-visible list gross price per million tokens remains that net price
   times `26/25`, rounded up to a whole atomic unit (the existing
   `grossAtomicPerMtok` rule for 400 basis points). A seller-issued promotional
   discount applies to the gross rate before usage pricing and quantization. The
   existing promotion rule floors each discounted per-million rate and keeps a
   positive discounted rate at a minimum of one atomic unit; that rate-level
   rounding happens before usage pricing. Exact collection is measured against
   the effective signed rates the buyer accepted, not against the undiscounted
   list price, so a promotion reduces both seller revenue and the Gyblos fee
   base.
2. Within each billable request, usage is first priced at the signed effective
   gross input and output rates with the existing combined once-only rounding:
   `raw = ceil((inputTokens × grossInputRate + outputTokens × grossOutputRate) / 1,000,000)`.
   The exact quantum is 26 atomic units. At every authorization or settlement
   point, the request's cumulative raw amount becomes
   `charge = 26 × ceil(raw / 26)`, the smallest multiple of 26 that is at least
   the raw amount; zero remains zero. Current streaming already prices
   cumulative request usage rather than independently rounding block deltas. The
   migration keeps that cumulative rule and quantizes the cumulative amount, so
   an interrupted partial claim and the final request charge are both canonical.
   Across separate requests, each final charge is a multiple of 26, so the
   channel cumulative amount remains canonical.
3. The seller receives exactly `25/26` of the canonical exact charge and the
   Gyblos treasury receives exactly `1/26`. The Gyblos share is exactly 4% of
   the seller share. Equivalently, `seller = 25 × charge / 26` and
   `fee = charge / 26`. For a charge that is not clamped by the signed ceiling,
   the seller share may include quantization atoms above the net portion implied
   by the signed effective gross rates, but it never falls below
   `ceil((25 × raw) / 26)`. A canonical exact charge leaves no payment-program
   treasury residual. A residual or redirected amount produced outside this
   canonical split is not a Gyblos fee.
4. The signed request ceiling is a hard upper bound after quantization. In an
   exact payment-session wire, every chargeable signed request ceiling is zero
   or a positive multiple of 26. A buyer-controlled local ceiling that is not a
   multiple of 26 rounds down before signing; if it rounds to zero, no positive
   exact request is admitted. Non-canonical exact-session ceilings are rejected
   before signing or admission rather than reinterpreted. Admission and
   preflight checks quantize before comparing with the ceiling. When that
   comparison proves excess before admission, admission refuses with the
   existing `BUDGET_EXHAUSTED` semantics. After admission, the migration
   preserves the existing metering-mode distinction unless a successor decision
   unifies it. Declared metering may clamp a charge only to a canonical signed
   ceiling. Streaming/block settlement refuses an above-ceiling checkpoint with
   the existing `LIMIT` semantics and never clamps it. No path may clamp to a
   non-canonical value. If output has already been produced when a refused
   streaming/block checkpoint is reached, the seller cannot charge the unpaid
   tail.
5. Channel deposits are caps, not charges or signed per-request ceilings, so
   they do not have to be multiples of 26. The existing 1,000,000-atom default
   and 10,000-atom minimum can remain unchanged. Cumulative canonical charges
   must stay within the deposit, so the spendable part is the largest multiple
   of 26 that does not exceed it. At those two values the unspendable remainder
   is 14 or 16 atoms respectively; it is never charged and returns to the buyer
   with the close or refund.
6. The migration uses a new, explicitly versioned payment-session wire and
   signing domain. The signed bytes bind the split-rule version, the 26-atom
   quantum, the splitter program identity and PDA derivation, the network and
   the fee treasury. Buyer and seller implementations must refuse a downgrade or
   mismatch between exact terms and the legacy split. New versioned functions
   implement exact splitting; existing `feeSplitBps`, `settlementShares`,
   receipt parsing and channel distribution keep their legacy meaning for
   existing terms.

Boundary examples:

| Raw gross usage | Canonical exact charge | Seller share | Gyblos share | Program residual |
| --------------: | ---------------------: | -----------: | -----------: | ---------------: |
|               0 |                      0 |            0 |            0 |                0 |
|               1 |                     26 |           25 |            1 |                0 |
|              25 |                     26 |           25 |            1 |                0 |
|              26 |                     26 |           25 |            1 |                0 |
|              27 |                     52 |           50 |            2 |                0 |
|              51 |                     52 |           50 |            2 |                0 |
|              52 |                     52 |           50 |            2 |                0 |
|              53 |                     78 |           75 |            3 |                0 |
|         1040000 |                1040000 |      1000000 |        40000 |                0 |

Exact collection cannot be implemented with the active integer-basis-point
split. The migration proposal sends 100% of the charge to a splitter
program-controlled PDA bound to the payment-channel terms. The splitter program
then pays the seller and Gyblos treasury exactly as above. Settlement must not
leave funds parked without a defined payout path: the implementation proposal
must either distribute in the same transaction or be revised before approval.
Before implementation, the splitter design must specify its upgrade authority or
immutability, who may trigger payout, behavior when a seller or treasury token
account is missing, refund and recovery paths, and how uncertain distributions
block further payments. It must also preserve or explicitly replace the current
verification strength. The active observer checks the `paymentSplits`
distribution hash, reads the seller and treasury transfer in the settlement
transaction, and compares those amounts with `settlementShares`. An exact design
must define the successor distribution commitment, correlate the splitter payout
transaction or transactions with the exact seller and treasury shares, and keep
uncertain or mismatched payouts blocking later payments. The buyer must verify
the signed splitter program identity and PDA derivation before opening or
signing. The product currently builds deposit payloads directly rather than
through the SDK scheme admission path, and the x402 `approveSplits` hook gates
only multi-recipient splits. The migration design must state whether that hook
remains as an additional admission control; in either case it is not a
substitute for exact-wire validation of a single 100%-to-splitter distribution.
The founder must approve those custody choices in a decision record or successor
ADR before implementation, and the splitter needs independent security review
before real funds.

The current configuration reuses the public Gyblos test treasury address for
mainnet. This ADR does not choose or rotate a treasury. Before the migration is
implemented, the founder must pin the per-network treasury and decide its final
custody arrangements; the exact wire then binds that treasury by network.

Existing channels and signed terms keep the 9616/384 approximation until they
close; never reinterpret them under the exact rule. Until the migration is
approved, implemented and reviewed for real funds, the current approximate split
remains the active behavior. This ADR does not authorize a program deployment,
payment, devnet or mainnet transaction.

## Consequences

- The smallest positive canonical exact charge is 26 atomic units instead of 1,
  and rounding once per billable request can add up to 25 atomic units to that
  request. For very small requests this can be many times the nominal
  net-plus-fee amount. The implementation PR must disclose this minimum and
  rounding amplification in buyer- and seller-facing documentation before the
  wire is enabled.
- Quantizing charges without changing the distribution would make buyers pay
  more while keeping the approximate split, so the charge rule and splitter
  migration must ship together in one explicit version.
- Declared metering keeps its existing ceiling trust boundary: when metered
  usage would exceed the signed ceiling, a clamped charge is limited to that
  canonical ceiling and the seller bears the shortfall against uncapped metered
  usage. The exact split determines only how the clamped amount is divided; it
  never charges the buyer above the signed ceiling.
- Receipts, metrics and explorer accounting must distinguish legacy 9616/384
  channels from exact channels by version. The payment program treasury residual
  remains separate from Gyblos fee revenue in both generations.
- The splitter is new on-chain custody and needs independent review before real
  funds. Funded-wallet, deployment and migration execution remain separate
  operational decisions.
- Exact atomic rounding, exact collection, the mainnet gate, promotion fee
  treatment and the final treasury/custody design remain unapproved until the
  founder records those decisions. This ADR must be updated to Accepted only
  with that approval.

## References

- [Payments](../payments.md#protocol-fee)
- [Protocol specification](../../packages/protocol/SPEC.md)
- `grossAtomicPerMtok`, `feeSplitBps` and `settlementShares` in
  `packages/protocol/src/payment-binding.ts`
- Combined once-only usage pricing in `packages/core/src/pricing-v2.ts`
- Current channel-distribution observation in
  `packages/payments-upto/src/channel-reconcile-evidence-observer.ts`
- Deposit construction in `packages/payments-upto/src/batch-opening-build.ts`
  and the x402 split-approval patch in `patches/@x402__svm@2.34.0.patch`
