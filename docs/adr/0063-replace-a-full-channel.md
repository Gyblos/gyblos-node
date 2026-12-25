# ADR 0063: Replace a channel that is full of requests

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

A channel takes `BATCH_SESSION_DEFAULTS.maxRequests` requests (128). The buyer
replaced a channel when its deposit or its time ran out, and never looked at the
number of requests. The next question was refused with `PAYMENT_SESSION_LIMIT`,
and the refusals went on until the seller closed the channel by itself, up to 15
seconds later. A question that arrived during that close was lost, and an API
key without a continue limit could not use that seller again. A coding agent
reaches the limit in less than two minutes.

The two sides could also disagree on the number. The seller counts a request
that was stopped before anything was signed, and the buyer forgot it.

## Decision

- A channel that reached its number of requests is an ended channel for the
  buyer, like an expired one. The next question closes it, waits for the final
  settlement and opens the new channel, all inside the same request. The
  `continue`, `ask` and `stop` rules apply as they do when the deposit is spent,
  except that no new recharge is signed for it
  ([ADR 0065](0065-recharge-an-open-channel.md)): a recharge adds money, not
  requests. As with an expired channel, the close comes first: the continue
  limit is checked for the new channel only after it, and that channel can open
  with less than the configured deposit when the wallet holds less.
- The buyer keeps the identifier and digest of a request that its seller
  counted, in `releasedRequests` of its own journal, so it never counts fewer
  than its seller. It can count a few more, when the seller refused a request
  before counting it. The channel then ends a little earlier.
- A seller can still end the channel first: it has another limit, an older
  release, or a close already in progress. When it refuses a question with
  `PAYMENT_SESSION_LIMIT` or `PAYMENT_SESSION_CLOSED` and nothing was shown, the
  buyer closes that channel. If the final settlement on chain charges exactly
  what the buyer had signed before that question, the question was not charged,
  and the buyer asks for a new quote and opens the new channel. With any other
  total, or without a settlement, the first refusal stands and the question is
  not sent again. A channel that was never charged is not replaced this way, so
  a seller cannot make the buyer open one channel after another for nothing.
- A channel that ended by its number of requests can be replaced by a question
  from an API key under `continue`, with or without a continue limit, as when
  its deposit is spent. The key's own limit still applies.
  [ADR 0064](0064-keys-replace-a-channel-the-owner-did-not-close.md) extends
  this to every close that the owner did not ask for.

## Consequences

- The person waits for one close and one opening instead of getting an error.
  The new channel never opens before the close is final, because a seller
  accepts one channel per buyer. Opening it earlier would need a second deposit.
- The chain decides whether the channel closed, not the seller's answer. A
  seller answers a close when the chain confirms it, and the buyer waits 20
  seconds for that answer (`operationMs`). When that wait ends, when the seller
  answers with an error or when the connection drops, the buyer looks for the
  settlement on chain for up to a minute before it refuses the question. A
  seller that it cannot connect to is refused at once.
- The buyer does not wait longer for the seller's answer here. That answer is
  not proof, and a longer wait would let a silent seller hold the question for
  more time. A close that the chain takes longer to confirm still ends the
  question without a charge, and the question is not sent again.
- The question is asked again at most `UNOPENED_QUOTE_RETRIES` times.
- No wire value changes. An older seller works with this buyer.
- A buyer journal that holds `releasedRequests` cannot be read by beta.18 or
  earlier.
- The new channel goes in the same journal.
  [ADR 0067](0067-keep-a-journal-small.md) keeps that journal small and raises
  the number of requests that a channel takes, so this change of channel is rare
  between updated sides.
