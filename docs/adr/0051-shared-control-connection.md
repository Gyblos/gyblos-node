# ADR 0051: Share one control connection per seller between questions

- Status: Proposed
- Date: 2026-12-22
- Owners: Gyblos maintainers

## Context

A seller admits one control connection per buyer (`maxPeerConnections`) and one
request at a time on it, and it accepts 5 control requests per second per buyer
with a burst of 10 (`CONTROL_CAPACITY`). The buyer opened one control connection
per question. Questions for the same model take turns to select a seller, but
two questions for different models of one seller, or two reasoning levels, did
not unless that seller was pinned. The seller refused the second connection, the
buyer counted that as a seller failure, and the seller was set aside for 30
seconds for every question, even with its payment channel open.

## Decision

Every control client of one buyer endpoint shares one connection per seller
(`packages/transport-iroh/src/control-link.ts`):

- requests take turns on the connection in arrival order. The turn covers only
  the exchange with the seller, never the answer to a question;
- each client keeps its own catalog, presence and promo code. Only the
  connection is shared;
- a client uses the connection from its first request. The connection closes
  when the last of them leaves. A client that leaves or is cancelled while
  others use the connection lets its request finish and drops the result,
  because the seller closes the connection when a request is cut;
- a request the seller does not answer within `queryMs` closes the connection,
  and a request made after that dials again. A native dial cannot be cut short,
  so its connection is closed if it completes later. Only the client that
  started a dial waits for it when it closes;
- when the connection drops or the stream ends before a complete answer, the
  client repeats that request once on a new connection, inside the same
  deadline. Each client does this once; every selection pass creates its own
  client. A refusal with a reason, a complete but invalid answer, a cancelled
  request and an expired deadline are never repeated. A seller that is over a
  limit can close the connection without a reason; the buyer cannot tell that
  from a drop, so it asks once more. Repeating is safe because the seller
  reserves nothing for a quote, the buyer accepts one answer, and a promo code
  stays valid for the buyer that used it;
- the wait for a turn counts against each request's own deadline and against the
  quote window;
- requests wait when they would exceed the rate the seller accepts, with one
  request of margin.

## Consequences

- Questions for different models of one seller are quoted one after the other
  over one handshake. The extra wait is one or two round trips per question.
- A seller that stops answering fails the questions that were waiting behind the
  unanswered request too, and is set aside as before. Other sellers are not
  affected.
- One dropped connection no longer sets a seller aside or ends a chat. Two in
  one question still do. A seller can receive the same request twice, and each
  counts against its request rate.
- The seller's limits do not change, so a buyer with this change works with
  sellers that have not updated.
