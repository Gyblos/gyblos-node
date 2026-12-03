# PayPal Sandbox prototype

This local prototype connects one PayPal Sandbox merchant to the pinned Gyblos
Ollama engines. The buyer approves a Sandbox authorization and pays USD 0.10 per
inference. When the session ends, the seller captures the accumulated amount
once, or voids the authorization if nothing was used.

An authorization is a hold, not a completed payment. The prices are fixed
demonstration prices, not token-based. The prototype uses one local seller, is
separate from the x402 payment paths and the network marketplace, and collects
no platform fee.

> **Warning:** Use PayPal Sandbox credentials and test accounts only; Sandbox
> transactions use simulated money. The prototype is not exactly-once and is not
> safe for live money or distribution. No live PayPal endpoint is used.

## Prerequisites

- The Node.js and pnpm versions pinned in `package.json`; see the
  [toolchain setup guide](../CONTRIBUTING.md#set-up-nodejs-and-pnpm).
- [Ollama](https://ollama.com/download) with its local server running; the agent
  adapter needs Ollama 0.20.0 or later. The prototype uses
  `http://127.0.0.1:11434/` unless you set `PAYPAL_SANDBOX_OLLAMA_ORIGIN` to
  another literal loopback origin.
- A
  [PayPal developer account and Sandbox REST app](https://developer.paypal.com/api/get-started/),
  with its **Sandbox** client ID and secret. Use the app's Sandbox business
  account as the seller and a separate Sandbox personal account as the buyer;
  PayPal's
  [Sandbox accounts guide](https://developer.paypal.com/sandbox-testing/accounts)
  shows how to find or create both.

Never put credentials or Sandbox account passwords in Git, screenshots or chat.

## Session limits

| Session limit | Attempts allowed (failed attempts count) |
| ------------- | ---------------------------------------- |
| USD 1.00      | 30                                       |
| USD 5.00      | 70                                       |
| USD 10.00     | 120                                      |

## What the journal stores

The private journal keeps payment IDs, the approved currency and prices,
accumulated cents, the phase, and digests of requests and idempotency keys. It
never stores prompts or responses, although anyone who can read it can test the
prompt digest against guesses. It takes an exclusive process lock. If the
configured terms change, an unfinished session doesn't resume under the new
prices or limits.

These states block the session until resolved:

- an unacknowledged chat response, which blocks chat and settlement;
- an interrupted inference, a lost acknowledgement, an uncertain payment or a
  storage failure;
- an unfinished earlier single-request journal.

A buyer who receives a chat response but withholds the acknowledgement can block
settlement, including earlier usage. When the page has received a response, it
can retry the acknowledgement without charging twice. Don't remove the journal
or lock to get past any of these states.

## Troubleshooting

### After a restart

Keep the prototype running while its checkout is open; if you stop it, close the
checkout tab first, because another process can reuse the local return address
after it exits.

### A start that stops for review

The checkout return is only a local signal. Before authorizing, Gyblos checks
the order, request reference, intent, amount and currency with PayPal. A missing
or contradictory answer stops the flow, and the journal blocks new orders until
you reconcile it. Another authorized merchant client could still change the
order between that check and the authorization, so don't modify the order from
another client while a session starts.

### Searching Sandbox transactions

The prototype doesn't query Transaction Search. To look up the Sandbox history
yourself, enable **Transaction search** on the same Sandbox REST app in PayPal
Developer. A reporting request needs an OAuth token with the
`https://uri.paypal.com/services/reporting/search/read` scope; if PayPal returns
an older token without it, request a token scoped to Transaction Search, keep it
private and use it only for reporting. Such a token may not authorize Orders or
Payments requests.

Search results can be delayed and reference fields can be missing. An empty
result, or a voided authorization alone, doesn't prove that no partial capture
happened. Keep an uncertain session blocked until it is reconciled.

## Adapter contract

Code that calls `@gyblos/payments-paypal` directly must pass the same order ID
and request ID to `isApproved` and `authorize`. A successful approval check
reserves a private, single-use token for that pair; an authorization without a
matching check fails before any payment request.

## Related

- [Bounded buyer API keys](buyer-api-keys.md)
- [Known limitations](limitations.md#prototypes)
