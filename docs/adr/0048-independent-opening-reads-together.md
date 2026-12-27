# ADR 0048: Send the independent chain reads of an opening together

- Status: Proposed
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

The first paid question of a conversation is the slowest one. When this was
measured, on 2026-12-21, on a channel prepared ahead
([ADR 0017](0017-prepare-paid-channel-on-selection.md)) the buyer waited for 20
chain reads, and a question that opens the channel waited for 14 buyer reads and
the seller's own. Almost every read waited for the one before it, also when it
used nothing from it, so each millisecond of RPC delay counted once per read.

## Decision

Reads that take no input from each other are sent together, and their answers
are still judged in the old order:

- the network check (genesis hash) and the finalized tip, at the start of every
  check of a channel's status, opening or settlement;
- in the proof of an opening, the channel's transaction list and its account,
  both of which only need the slot of that tip;
- the network check and the wallet balance;
- the two hints of a new opening, the blockhash and the slot.

No check is removed and no answer is reused: the same reads are made, with the
same arguments, commitment and minimum slot. An answer sent with the network
check counts only after that check passed, and when both fail the network error
is the one reported. The journal is read before the network check instead of
after it, so the tip is still requested after the journal was read.

## Consequences

- With 175 ms of simulated delay per read, the answer on a prepared channel went
  from 4.3 s to 2.8 s, and the one that opens the channel from 6.9 s to 5.4 s
  (medians of three runs of the real CLI over the lab chain, on 2026-12-21). On
  2026-12-27, after channels could be recharged, the question that opens the
  channel took from 4.9 s to 6.0 s in ten CI runs without this change, and 3.4 s
  and 4.3 s in two runs with it, with 100 ms per read.
- `tests/channel-opening-read-trips.test.ts` pins which reads travel together,
  so putting them back in series fails it, and that a missing or mismatched
  journal is refused without a chain read.
- A successful check makes the same number of reads, but up to two of them are
  in flight at once. When the first of a pair fails, the second was already
  sent: its answer is discarded.
- While a deposit has not landed, each look for it sends the transaction list
  with the account, so it makes one more read than before. The missing account
  decides the answer: the look does not wait for the list, and a list that fails
  does not change it. The list is not cancelled, so on a slow RPC a few of them
  can overlap, each within its own time limit.
- A deposit that becomes final between the two answers can show an open account
  and no transaction yet. That look says that the deposit is not there, and the
  next one finds it. It never proves that the deposit is absent.
- An unreadable or mismatched journal is refused before any chain read. With a
  wrong network or an unreachable RPC as well, the journal's error is the one
  reported. While it waits for a deposit, the seller stops on a missing or
  mismatched journal and asks again on one it cannot read.
- An RPC that does not answer can leave two failure diagnostics where it left
  one, because the discarded read reports its failure too.
- `rpc-read` in the request timing sums the length of every read, so it can be
  longer than the time the question waited.
- The proof that a deposit never landed is unchanged.
- The proof of a prepared channel is still repeated within one question.
  Removing a repetition removes a check and is not decided here.

## Alternatives considered

- One `getMultipleAccounts` for several accounts. The buyer reads one account
  per step, so it saves nothing there. The seller's token accounts are read
  inside the payment SDK.
