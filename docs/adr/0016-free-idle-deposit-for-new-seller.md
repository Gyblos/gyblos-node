# ADR 0016: Free an idle channel's deposit when a new seller needs it

- Status: Accepted
- Date: 2026-12-17
- Owners: Gyblos maintainers

## Context

Once the wallet's USDC was locked in open channels, a new seller's opening could
not be funded, even when every channel was idle and nearly unspent. The question
was refused until a channel expired, up to an hour later.

## Decision

When a fresh opening cannot be funded from the spendable balance (ADR 0015), the
buyer closes idle open channels one at a time, least recently used first, and
stops once the balance reaches the opening floor: the minimum deposit or the
question reserve (ADR 0014). It then opens the new channel with the freed
balance.

- A channel is idle when it is open and has no request in flight, no
  reservation, no uncertain or unsettled payment, no pending opening, is not
  being renewed, is not retired and has not expired. The seller being opened is
  never closed.
- Before any channel closes, the buyer observes the idle channels in least
  recently used order, until the channels still open can reach the floor.
  Observing a channel runs inside the seller's touch and resolves a settled
  channel there, so no request can start in between. A channel the seller
  already settled counts as zero: its refund is already in the wallet balance.
- Only then the channel count (`max_channels`) and the continue limit are
  checked. The channel count treats the new channel as open and still counts the
  planned channels, which close only after the check passes. The continue limit
  is checked as if the planned channels were closed and the new channel were
  open, and it counts the full deposit of the new channel. If either refuses,
  nothing is closed.
- The close is the existing cooperative close, bounded by its existing deadline.
  Each refund counts once, from its settlement. If a planned close refunds less
  than its estimate, the buyer may observe and close the next idle channels in
  the same order, including ones beyond the checked plan, and the question is
  refused if the floor is still not reached. If a close fails, the question is
  refused after the closes that already ran.
- The planned closes start only when the wallet balance plus their estimated
  refunds reaches the floor. Otherwise nothing is closed and the opening is
  refused as before.
- If an observation or a close fails or does not return in time, the question is
  not sent. It is refused as never sent with `PAID_BUYER_BALANCE_FREEING` (HTTP
  429). Except for a busy seller, the question does not retry the close, and no
  journal or lock is cleared. A question that was already waiting when a close
  failed does not repeat that close: it observes the channel once more and, if
  it is still open, is refused the same way. The channel may still be closing:
  the seller may settle it, and a later observation counts that settlement at
  zero.
- A seller whose turns are all taken answers a close with busy. The buyer asks
  again for up to 30 seconds (`idleCloseBusyMs`), with a growing pause and
  inside the time limit of the question, and only then treats the close as
  failed. The seller is usually answering another buyer.
- Once the balance is freed, the buyer asks the same seller for a new quote.
  That quote may not raise the prices or the maximum of the one before. The
  freed balance stays reserved for that question, also when it moves to another
  seller, until the question opens a channel, ends or is cancelled, and never
  for more than 15 seconds (`freedDepositMs`). Another question that needs that
  balance waits for it and then looks again.
- A question looks again only while another question closes a channel or holds a
  freed balance, or while a channel check runs, and at most 10 times
  (`balanceLooks`). Then it is refused for its balance.
- One question closes idle channels once. It closes more only when the balance
  it freed cannot reach the floor of its next seller. If the wallet shows the
  refund late, the question waits for it instead of closing another channel.
- An API key reserves the maximum of the question before the first close, so a
  question that the key cannot pay closes nothing.
- Questions that arrive with an API key and have no chosen or fixed seller close
  at most 10 idle channels in any 10 minutes for each wallet
  (`BUYER_IDLE_CLOSES`). This bounds the network fees of the closes and openings
  that a program can cause. At the limit nothing is closed, and the question is
  refused for the balance as before. Questions with a chosen or fixed seller,
  and those of the person in the app or the command line, are neither counted
  nor limited, so a key at its limit does not stop them. A close that the seller
  refused, or that is known not to have been sent, does not count, also when the
  question is cancelled while the seller is busy; one that may still land does.
  The count is kept in memory by the running buyer, so it starts again when the
  buyer restarts.
- A failed or unsettled close records a diagnostic with the code
  `IDLE_DEPOSIT_CLOSE_FAILED` or `IDLE_DEPOSIT_CLOSE_UNSETTLED`, and a second
  one with the code of the refusal when there is one. It never records the error
  text.
- An unpinned request, from the app, the command line or an API key, first moves
  to another seller with a usable open channel that can answer it. Only when
  none can does the buyer free idle channels, for the seller it chose first and
  with a new quote from it. It never uses the first quote again, because a retry
  would repeat its authorization, and it closes nothing when the new quote
  raises the prices or the maximum. A channel that another question opened
  meanwhile is asked before any channel closes. When no other seller holds a
  usable open channel, the request frees on its first attempt, and so does a
  pinned request or one for a seller the user chose.
- A request that waited for its turn at a seller is not pinned to it for this
  rule. The buyer returns it to that seller only to keep its place, so it frees
  nothing on its first attempt while another seller holds a usable open channel.
  A request of a buyer set to use that one seller stays pinned.
- A channel that is still opening counts as held even when the question that
  asked for it was cancelled. A later request the wallet cannot fund moves to
  that seller and pays from that deposit. An open channel whose first payment is
  uncertain does not count: that seller takes no question until the payment is
  settled, and it never blocks another one
  ([ADR 0050](0050-payment-in-doubt-blocks-one-seller.md)).
- The channel of a seller the buyer stopped using
  ([ADR 0062](0062-stop-an-overbilling-seller-for-an-hour.md)), or of one that
  did not deliver a paid answer, does not count as a usable open channel. When
  it is the only one, idle channels are freed as if there were none. When it is
  closed, it has no priority: the order is still least recently used first.
- A free seller that could answer at a lower reasoning level is tried before
  idle channels are closed. Only when a stopped seller holds one of the channels
  is the deposit freed first. If another seller with an open channel that can
  answer is only busy, the buyer waits for it, or for the free seller, and frees
  nothing ([ADR 0059](0059-reasoning-levels-from-agents.md)).
- Stop mode, ask mode and automatic opening off never close a channel for an
  opening.

## Consequences

- The new channel can be smaller than the default deposit: freeing stops at the
  floor, not at the full deposit.
- A closed seller gets a new channel the next time it is needed, under the same
  settings.
- If the seller gives no new quote after a close, the question takes the refund
  to another seller. If there is none, it is refused and the refund stays in the
  wallet.
- Ask mode does not free channels, because closing another channel needs a
  confirmation the command line cannot give.
- The desktop shows the refusal with its existing busy reason; a dedicated line
  needs a copy decision.
- Known limit: the next new-seller question starts with the same least recently
  used channel. A seller that never closes costs one close wait to each such
  question asked after the last failed close, until it settles or the channel
  expires. Questions asked together share one wait. Skipping that channel for
  one question is the follow-up option; it is not implemented here.
- The close of a stopped seller's channel is the same cooperative close: that
  seller pays the network fee, and the buyer gets back the deposit less what it
  already paid. A stopped seller that is offline, or does not close, keeps the
  deposit until the channel expires or the person closes it. After one close
  wait, shared by the questions already waiting, a free seller can answer an
  unpinned question with a reasoning level above `off`; any other question is
  refused as never sent.
- Two models that take turns on one deposit close one channel for each switch,
  up to the limit above. The person gets back the exact unspent amount, and the
  sellers pay the network fees. A model that an open channel can serve closes
  nothing.
- When the only channel has an answer in progress, a question for another model
  is refused for the balance, because that channel is never closed.
