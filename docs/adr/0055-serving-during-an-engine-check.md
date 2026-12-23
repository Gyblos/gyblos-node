# ADR 0055: Keep serving while the engine check runs

- Status: Proposed
- Date: 2026-12-23
- Owners: Gyblos maintainers

## Context

A seller checks its engine in the background. Each successful check is good for
four minutes, and the next one starts when two minutes are left, in a gap
between two answers. The documented rule was that the seller fails closed at
once during a check: from its first moment it answered busy, and its catalog,
its prices and the paid requests for prices it had already given were refused,
although the previous check still had about two minutes left.

In a conversation without pauses, the gap between two answers is when the next
question arrives. Measured with real commands on a local chain with a fake
engine:

| When the check starts                                   | What the buyer did                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| before the price request                                | went to another seller and paid a second deposit, 117 and 207 seconds after starting |
| after the price, before the paid request                | went to another seller and opened a second deposit                                   |
| after the price, before the paid request                | failed with `PAID_EXECUTION_BUSY`                                                    |
| probably after the price, while the channel was opening | failed with `PAYMENT_SESSION_OPENING_PENDING`                                        |

[ADR 0053](0053-known-seller-off-the-list.md) makes the buyer wait for its own
seller in the first case. The others can only be solved by the seller.

## Decision

The orchestrator of the 0.1.0-beta.20 work decided this change of the rule.

While the previous check is still valid, a running check does not make the
seller busy and does not invalidate its catalog, its prices or a paid request.
The seller also goes on signing its catalog again during a long check, so the
catalog does not expire before the check does.

The rest of the rule stays:

- A check that fails, finds another model or reaches its 90-second deadline
  closes the seller at once, even if the previous check had time left. A price
  given before that is refused before anything is charged, also when the paid
  request had already been accepted and only had to reach the engine.
- When the previous check has expired, the seller refuses, and a new check
  starts at that moment instead of at the next 10-second tick. A seller with
  other offers lists only those meanwhile. If the engine has not finished a
  cancelled check at that moment, the seller says expired, and the new check
  waits for the engine and the next tick.
- A seller that is busy, with a check or with an answer, says busy until it
  ends. Before, its 60-second catalog could expire during a long answer, or the
  seller could leave the index, and it then answered expired or `STALE`. A buyer
  that chose that seller retried those in silence for 10 seconds and failed; on
  busy it waits and says so. A buyer with a channel there waits a few seconds. A
  buyer open to any seller moves on, as it already did at the start of every
  answer.
- A question cancels a running check. The cancelled result is discarded and the
  previous check keeps its own end; it is not extended.
- One check at a time. Until the engine finishes a cancelled check, the seller
  starts no other, and gives no price once the question that cancelled it ended.

## Consequences

- A check in the gap between two answers no longer costs a second deposit or a
  refused question.
- If the engine breaks, the seller goes on giving prices until a check fails or
  the previous one ends, whichever is first. A check that hangs takes 90 seconds
  to fail, and questions, also ones the caller gives up, can cancel one check
  after another. The limit is therefore four minutes after the last good check;
  before, it was two minutes unless the seller was answering all the time. A
  question that reaches a broken engine fails and is not charged, and that
  failure closes the seller. A new buyer can still have opened a channel for it:
  the deposit is made and stays in that channel, unspent, until it is used or
  returned.
- The same limit holds for a model replaced behind the engine: answers until
  then come from the new model and are charged, and one that started before the
  limit runs to its end.
- In a conversation whose gaps are always shorter than a check, every check is
  cancelled until the previous one expires. The seller is then busy for one
  check, about once every four minutes. Just before that, its prices last only
  as long as the check does.
- When a check succeeds, the catalog is signed again at once, as before. A price
  request that arrives in those milliseconds still gets `STALE`, and the buyer
  retries it ([ADR 0035](0035-renewing-catalog-retry-series.md)).
