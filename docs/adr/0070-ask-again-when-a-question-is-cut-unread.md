# ADR 0070: Ask again when the connection is cut and the seller proves that nothing was charged

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers
- Amends: [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md), for a question
  whose doubt ends within the same request

## Context

A connection can be cut right after the buyer sent a paid question, for example
when the seller has just come back. The buyer cannot know if the seller read the
question. It ended the request as `PAID_EXECUTION_INTERNAL_ERROR`, and its
background review proved less than a second later that nothing was charged. The
person saw an error although the seller was working.

## Decision

When the connection is lost after a question was sent and before any part of the
answer arrived, the buyer looks for proof 2 of ADR 0050 within the same request.
It tells the seller to stop that question and asks for the snapshot of the
channel, for at most 4 seconds.

- With the proof (the channel is open, holds nothing for the question and has
  the buyer's total), the buyer releases the question at zero, asks for a new
  quote and sends it again to the same seller. The new quote passes the same
  checks as any other. This happens at most 3 times for one question.
- Without the proof, nothing changes: the request ends with the error, the
  question stays in doubt and is not sent again.
- A question that the person stopped, one with text already shown, and one with
  a signed part are never sent again.

## Consequences

- The person gets the answer instead of an error, also with sellers of earlier
  releases, because only the buyer changes.
- A question can reach the seller's engine twice when the seller had started it
  before the cut. It is paid once: the first one is released at zero before the
  second is sent.
- When the seller is gone, the error can take up to 4 seconds more.
