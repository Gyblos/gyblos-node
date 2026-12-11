# ADR 0009: Exact protocol fee collection requires a quantized charge and splitter

- Status: Accepted as a migration direction; not active in the current payment
  wire
- Date: 2026-12-11
- Owners: Gyblos maintainers

## Context

The product fee is 4% added to the seller's net price. If the seller's net
amount is `N`, the buyer's total is `1.04 × N`, so the seller and Gyblos shares
of an exact charge are `25/26` and `1/26`. USDC amounts move in indivisible
atomic units, so the exact rule must also say how fractional atoms are rounded.

The active payment-channels program distributes a charge by integer basis points
summing to 10,000 and floors each payout. No pair of integer basis points can
represent `25/26` and `1/26`, because 10,000 is not divisible by 26. The current
9616/384 split is therefore approximate even before floor dust; any remaining
dust goes to the payment program's own treasury, not to Gyblos.

## Decision

Keep the confirmed seller-net economics. The exact migration uses these atomic
rounding semantics:

1. The seller still configures a net price per million tokens. The buyer-visible
   gross price per million tokens remains that net price times `26/25`, rounded
   up to a whole atomic unit (the existing `grossAtomicPerMtok` rule for 400
   basis points).
2. Within each billable request, usage is first priced at the signed gross input
   and output rates with the existing combined once-only rounding:
   `raw = ceil((inputTokens × grossInputRate + outputTokens × grossOutputRate) / 1,000,000)`.
   At every authorization or settlement point, the request's cumulative raw
   amount becomes `charge = 26 × ceil(raw / 26)`. Streaming checkpoints use that
   telescoping cumulative amount rather than independently rounding each block
   delta, so an interrupted partial claim and the final request charge are both
   canonical. Across separate requests, each final charge is a multiple of 26,
   so the channel cumulative amount remains canonical. A positive result is
   therefore rounded up to the next multiple of 26 atomic units; zero remains
   zero.
3. The seller receives exactly `25/26` of the canonical exact charge and the
   Gyblos treasury receives exactly `1/26`. The Gyblos share is exactly 4% of
   the seller share. Equivalently, `seller = 25 × charge / 26` and
   `fee = charge / 26`. The seller share may include rounding atoms above the
   raw metered net amount, but an implementation must never let it fall below
   that net amount rounded up to whole atomic units. The signed request ceiling
   applies to the canonical exact charge after quantization; an implementation
   must never charge more than the buyer authorized.
4. A canonical exact charge leaves no payment-program treasury residual. A
   residual or redirected amount produced outside this canonical split is not a
   Gyblos fee.

Boundary examples:

| Gross usage before the quantum | Canonical exact charge | Seller share | Gyblos share | Program residual |
| -----------------------------: | ---------------------: | -----------: | -----------: | ---------------: |
|                              0 |                      0 |            0 |            0 |                0 |
|                              1 |                     26 |           25 |            1 |                0 |
|                             25 |                     26 |           25 |            1 |                0 |
|                             26 |                     26 |           25 |            1 |                0 |
|                             27 |                     52 |           50 |            2 |                0 |
|                             51 |                     52 |           50 |            2 |                0 |
|                             52 |                     52 |           50 |            2 |                0 |
|                             53 |                     78 |           75 |            3 |                0 |
|                        1040000 |                1040000 |      1000000 |        40000 |                0 |

Exact collection cannot be implemented with the active integer-basis-point
split. The migration must send 100% of the charge to a splitter
program-controlled PDA bound to the payment-channel terms. The splitter program
then pays the seller and Gyblos treasury exactly as above. That splitter program
and PDA derivation, the quantized charge rule and the channel version must be
bound into a new payment-session wire, vectors and journal migration before use.
Existing channels and signed terms keep the 9616/384 approximation until they
close; never reinterpret them under the exact rule.

Until that migration is implemented and reviewed for real funds, the current
approximate split remains the active behavior. This ADR does not authorize a
program deployment, payment, devnet or mainnet transaction.

## Consequences

- The smallest positive canonical exact charge is 26 atomic units instead of 1,
  and rounding once per billable request can add up to 25 atomic units to that
  request. This is part of the future wire change, not the current behavior.
- Quantizing charges without changing the distribution would make buyers pay
  more while keeping the approximate split, so the charge rule and splitter
  migration must ship together in one explicit version.
- Receipts, metrics and explorer accounting must distinguish legacy 9616/384
  channels from exact channels by version. The payment program treasury residual
  remains separate from Gyblos fee revenue in both generations.
- The splitter is new on-chain custody and needs independent review before real
  funds. Funded-wallet, deployment and migration execution remain separate
  operational decisions.

## References

- [Payments](../payments.md#protocol-fee)
- [Protocol specification](../../packages/protocol/SPEC.md)
