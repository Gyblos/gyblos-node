# ADR 0060: Requests per minute of a paying buyer

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

A seller accepted 30 requests per minute from each buyer, free or paid. A coding
agent sends one request for each step, and it reaches 30 in less than a minute.
The seller then closed the connection without saying why. The buyer took that as
a failure, rested its only seller for 30 seconds and answered that every seller
had failed. Some agents stop at that error.

With one paid channel on a local chain and an engine that answers at once, one
buyer sends about 77 requests per minute, with two connections for each. A real
model is slower.

## Decision

- A buyer gets 30 requests per minute, and up to 120 when the seller answers and
  charges them. Refused requests keep counting as before. `requests_per_minute`
  in the file is still one limit for free and paid requests.
- The total per minute goes from 256 to 330: eight buyers that hold a control
  connection keep their 30, and one of them can reach 120. A paying buyer goes
  above 30 only with what none of them has reserved. A seller that answers
  several requests at once adds the same difference for each one.
- The connection limits cover those requests: 300 per buyer, 600 per address and
  4,800 in total before the handshake.
- A seller that refuses a control connection says why, in the reason of the
  close: the buyer reached its limit, with the milliseconds left, or the seller
  is busy. It says nothing else.
- The limit is not a failure of the seller. The buyer uses another seller, or
  waits the time left and continues inside the same request. When that time does
  not fit, or the buyer is set not to wait, it answers HTTP 429
  `SELLER_RATE_LIMITED` with `Retry-After`.
- An earlier seller gives no reason. The buyer asks it once more, because any
  seller can drop a connection for another reason. If it closes again, the buyer
  waits when it sent that seller 30 requests in the last minute, and treats the
  close as a failure otherwise.

## Consequences

- An agent at full speed does not reach the limit of one updated seller, and
  with an earlier seller it waits instead of failing.
- The buyer believes the time that a seller declares, up to one minute, so a
  false one can make a request wait. It delays only requests that no other
  seller can take, never past the time of the request.
- An earlier buyer does not read the reason and keeps resting the seller for 30
  seconds, but it reaches the limit much later.

## Alternatives considered

- Raise the limit for every request. Free requests cost the buyer nothing, so
  few buyers could use the whole total.
- Only raise the number. An agent that reaches it would still see a false
  failure, and an earlier seller would still stop at 30.
- A new key for the paid limit. Nobody asked for it, and one key already sets
  both.
