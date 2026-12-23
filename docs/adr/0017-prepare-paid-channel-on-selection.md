# ADR 0017: Open a paid seller's channel when the user picks it

- Status: Accepted
- Date: 2026-12-17
- Owners: Gyblos maintainers

## Context

A paid channel opens on chain before the first paid question can be sent. The
deposit takes minutes to confirm, so the first question waited for that
confirmation, even though the user had already chosen the seller in the model
menu.

## Decision

A buyer can prepare a channel for one seller it was asked to use: the desktop
does so when the user confirms a paid model or seller, and the command line does
so with `gyblos buyer start --seller <nodeId> --prepare`. A preparation is the
opening that the first question would otherwise run, with no question attached.

- The desktop waits 400 ms after the last confirmed pick before it asks. A free
  pick, or another pick, cancels a pending request, so only the settled choice
  is prepared, and nothing is asked for a free model or a dialog the user
  closed.
- The local buyer accepts the request (`202`) and runs the preparation in the
  background on its own lifetime, so the opening keeps its full time budget and
  no HTTP deadline cuts it short. A failure is recorded as a content-free
  diagnostic (component `buyer-channel`, operation `prepare-channel`); the
  command line prints the code and fixed text of a question refused for the same
  reason.
- Before the pool is touched, the preparation passes the same channel check as a
  question: channel eligibility, the start check (ADR 0013), the credential
  gate, retired sellers and the sellers the buyer stopped paying. For a model
  whose tokens the buyer counts itself, its token counter must be ready too, and
  the channel opens with it, so that a long answer can be paid in parts. It is
  refused when paid answers are off.
- The preparation quotes the chosen seller with its minimum deposit as the
  maximum, or the buyer's maximum per answer when that is lower, so a seller
  whose price for one input and one output token is above it gets no deposit. A
  real question costs more and can still be refused. It also makes the
  confirmed-price check of a question, twice as a question does: a price the
  buyer has not accepted gets no deposit. As a first question would, it records
  the index price when none is confirmed yet, even if no channel opens; with
  `--accept-price-change` it records nothing. The channel itself opens with the
  saved deposit, or the remaining balance below it (ADR 0015). The first
  question then uses the open channel without another deposit.
- It runs through the same pool, budget, intent and opening path as a question:
  the opening intent is recorded before the deposit is built, and the deposit is
  sent once, on the seller's OPEN request. The intent is cleared only when the
  request was never sent. A question that follows a finished preparation does
  not open again.
- Preparing again returns without a change. A preparation that is refused,
  abandoned or fails before the deposit leaves no pool state, and the next
  question behaves as it does today, except that the confirmed price may already
  be recorded. Insufficient balance refuses before any entry is created.
- A preparation never opens a channel when the policy forbids one: stop mode and
  automatic opening off refuse it, as they refuse a question. Ask mode refuses
  it too, even for a first channel a question could open, because a preparation
  spends before the user has asked anything.
- While a preparation runs, questions to other sellers and free questions go on;
  a question to the seller being prepared waits for that preparation and is then
  answered on its channel, without a second opening or deposit, and closing the
  buyer stops the preparation.
- A seller accepts one control connection per buyer, so requests that name the
  same seller ask it for a quote one after the other. A question sent as soon as
  the user picks a model does not compete with its own preparation.
- Once the deposit is confirmed, the preparation records the channel as open. A
  deposit that lands after its preparation gave up, or after the buyer closed,
  is recorded by the [reconciliation job](../channel-reconcile.md). A buyer that
  was killed leaves its request on the row; the job frees it at the next start,
  because the channel journal shows that the request was never written.
- A deposit that is only slow never refuses a question. After a restart, a
  question to the seller whose deposit is on its way, or another preparation of
  it, waits for finalized evidence of that deposit, and questions to other
  sellers go on.
- The seller is an explicit choice, so an idle channel may be freed for it on
  the first attempt, under ADR 0016. Nothing is freed for a free model or when
  the policy refuses a new channel.
- The question path, its price checks, the start check (ADR 0013) and the
  question reserve (ADR 0014) are unchanged.

## Consequences

- The first paid question after a pick does not wait for the deposit when the
  wallet can fund it.
- A preparation that fails shows its reason to the desktop only as a reason
  code, and to the command line as described above; the question path still
  reports its own errors.
- A channel that opens during a preparation and is not used stays open as an
  idle channel, as any channel opened by a question would.
