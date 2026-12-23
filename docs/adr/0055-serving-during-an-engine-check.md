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
  given before that is refused before anything is charged.
- When the previous check has expired, the seller refuses, and it answers busy
  while the new check runs. It says busy, not expired, although its catalog has
  expired too, so a buyer with a channel waits for it.
- A question cancels a running check. The cancelled result is discarded and the
  previous check keeps its own end; it is not extended.
- One check at a time. Until the engine finishes a cancelled check, the seller
  starts no other, and gives no price once the question that cancelled it ended.

## Consequences

- A check in the gap between two answers no longer costs a second deposit or a
  refused question.
- If the engine breaks, the seller can go on giving prices until the running
  check fails: at most its deadline of 90 seconds. Between two checks this was
  already so for up to two minutes. A question sent to a broken engine fails and
  is not charged, and that failure closes the seller.
- The same holds for a model replaced behind the engine: it is found when the
  check ends, not when it starts.
- In a conversation whose gaps are always shorter than a check, every check is
  cancelled until the previous one expires. The seller then checks as soon as
  the current answer ends and is busy for that one check, about once every four
  minutes.
- When a check succeeds, the catalog is signed again at once, as before. A price
  request that arrives in those milliseconds still gets `STALE`, and the buyer
  retries it ([ADR 0035](0035-renewing-catalog-retry-series.md)).
