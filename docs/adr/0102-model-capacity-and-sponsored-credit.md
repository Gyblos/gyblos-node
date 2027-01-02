# ADR 0102: Model capacity and seller-sponsored credit on shared buyers

- Status: Accepted
- Date: 2026-12-29
- Owners: Gyblos maintainers

## Context

A seller can run several offers on one engine. A gateway can send requests from
accounts with different balances through one buyer. The seller controls capacity
and sponsorship for each model. The credit service owns the buyer's welcome
balance. [Free inference](0113-open-gateway-free-buyers.md) and
[prepaid credits](0099-managed-gateway-credit-and-shared-channels.md) have
separate funding rules.

## Decision

Apply the [seller policy](0094-seller-model-policy.md) to shared buyers. Admit a
request only within both the seller and model limits. The public catalog keeps
its two prices. A separate signed declaration binds the shared limit, per-model
limits and welcome eligibility to the exact catalog. A reader can request it
with `policy=1`. Treat a missing or invalid declaration as unknown. It reserves
no capacity and grants no authority to spend.

A channel has a separate limit. Only a paid request without tools can negotiate
`session_window_v1` with a seller that recounts usage. The seller signs the
option and `blockWindow` together in its private offer. Without agreement the
buyer keeps the existing sequential path. A larger window cannot increase the
seller's generation limit.

For a sponsored request, require an eligible grant, a designated seller and
model, and a positive private daily limit. Before asking the service to reserve
credit, the seller holds its own maximum cost against the model's local UTC-day
budget. A definite refusal releases that hold. An accepted report releases the
unused part within the same day. An uncertain outcome consumes the local
allowance conservatively. The service independently reserves against the buyer's
grant and reconciles the signed report. Neither the daily limit nor its
remaining balance travels with the reservation. A zero-price request uses no
grant.

When the campaign accepts the gateway as an issuer, the gateway signs the
verified numeric GitHub ID, account creation time and approved buyer identity as
part of the claim. The service enforces one claim per GitHub identity across
issuers. The gateway pins a confirmed claim to its buyer, retrieves the grant
through a service binding and passes it privately to the matching host. The
browser sees balance and expiry, never the signed grant or buyer signing key.

A campaign-only configuration can omit free offers if each shared buyer has a
pinned identity and an explicit campaign selection. The issuer and credit
service must be present before registration opens. A slot without a campaign
requires at least one free offer. These checks keep a priced model from being
advertised as free.

## Consequences

Keep the assigned buyer available until grants expire and preserve the local
budget across seller restarts. A refusal cannot silently switch to prepaid funds
or resubmit a prompt. Account and key quotas still apply. An earlier catalog
reader can ignore the declaration. Existing credit signatures remain valid for
requests without negotiated cache accounting. See the
[wire contract](../../packages/protocol/SPEC.md#seller-policy-declaration-v1),
[operator guide](../gateway.md) and
[acceptance checks](../gateway-free-acceptance.md).
