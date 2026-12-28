# ADR 0090: Prepaid inference credits and shared seller channels

- Status: Accepted
- Date: 2026-12-26
- Owners: Gyblos maintainers

## Context

A developer can already use a dedicated wallet-free buyer under
[ADR 0089](0089-hosted-gateway.md). Free and welcome usage depend on that
buyer's node identity. Requiring a persistent buyer, a wallet or a deposit from
each customer of a paid gateway would also tie customer onboarding to the seller
network. A single seller may have room for many concurrent requests, while the
current payment session authorizes one ordered reservation at a time.

## Decision

The hosted gateway sells nontransferable inference credits in USD and uses its
own reusable payment channels to buy inference from selected sellers.

The deployment remains invitation-only. An operator can invite a GitHub ID for
direct web sign-in and omit the dedicated buyer. Better Auth provides state and
PKCE support, the authenticated session and the API key lifecycle. The gateway
checks the GitHub numeric ID on callback, discards the provider token and checks
membership again for sessions and keys. This option covers managed inference and
explicitly connected provider keys. The device flow continues to authorize a
personal buyer for the original free and welcome offers.

The Worker records verified top-ups and account-level reservations, releases and
captures in one D1 database, with amounts in integer micro-USD. A receipt
uniquely identifies the funding event. An API key needs explicit permission to
spend credits. There is no cash withdrawal, customer-to-customer transfer or
customer signing key. The selected BYOK provider bills its own customer
directly. Neither errors nor exhausted credit silently switch the funding
source.

The operator maintains separate USDC liquidity, keys and exposure limits. Each
paid route points to an authenticated, operator-controlled buyer for a pinned
seller. The native route uses one delegated buyer key and preserves existing
sequential behavior. For HTTPS, a seller process adapts an OpenAI-compatible
engine and owns the seller half of the existing payment channel. Only the native
processes access payment keys. The Worker and the dashboard import no merchant
runtime.

For HTTPS, the buyer groups admitted requests into a bounded manifest. The
parties reserve its total ceiling, execute the lines concurrently, compare the
ordered per-line charges and accept one cumulative voucher. The manifest commits
to the channel, previous total, unique line IDs, request digests and ceilings.
Each digest binds the agreed offer and the exact normalized purchase. The
signing and settlement contracts stay unchanged. Independent local journals
preserve the batch and its measured lines, excluding prompt and answer text. A
seller's reported token counts remain a trust assumption. The buyer checks the
response shape, usage limits, prices and invoice arithmetic.

## Consequences

Customers can share a buyer while keeping separate balances and histories. The
operator bears funding, refund, provider and chargeback risk. The retail tariff
and the native channel charge each derive from the same seller prices. The
[operator guide](../gateway.md#charge-a-request-and-reconcile-the-seller)
specifies their separate rounding rules.

A slow line can delay the final acknowledgement for every line in its batch.
Tokens can stream earlier. A lost response after possible execution keeps the
affected funds reserved and stops further work with that seller under
[ADR 0050](0050-payment-in-doubt-blocks-one-seller.md). Receipts can reconcile
completed work without replaying prompts. A timeout alone proves neither
non-delivery nor payment. The channel closes independently of browser sessions
and customer credits.

An HTTPS route currently pins one offer and one channel generation at a time.
Its capacity is an admission limit. A new generation requires reconciliation and
an explicit operator decision. See
[HTTPS seller operations](../managed-merchant.md) for deployment, recovery and
trust boundaries.
