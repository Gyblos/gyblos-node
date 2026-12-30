# ADR 0047: A stopped answer is a shorter answer, billed for what arrived

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers
- Extended by: [ADR 0090](0090-stop-connection-needs-a-running-answer.md)

## Context

A buyer that stopped a paid answer closed its connection, so it paid nothing for
the text it had read, and the seller had already paid its engine. The channel
stayed busy until the next request released it
([ADR 0046](0046-next-request-releases-unsigned.md)). Paying nothing is unfair
to the seller, and paying the reserved maximum is unfair to the buyer.

## Decision

Stopping means "the answer ends here". The buyer keeps the paid connection open
and sends a stop notice on a separate one, `gyblos/session-stop/1`, naming the
channel and the request. The seller takes the buyer's identity from that
connection and stops only that buyer's own running request; any other notice has
no effect. It then stops the engine, saves one bill for the delivered text and
ends the answer the usual way. The buyer verifies the bill, signs it, and the
seller confirms. No transaction or deposit is involved.

The seller declares the bill and the buyer verifies it, as in a complete answer:

- An offer recounted with a tokenizer recounts the delivered text.
- A declared offer uses the counts the provider gave during the answer (vLLM's
  `continuous_usage_stats`, and the input count at the start of an Anthropic
  Messages stream). For text without a count, it estimates tokens from the
  characters and token counts of complete answers of the same offer, kept in
  memory with input and output apart. Each buyer's answers give one ratio, and
  the estimate uses the middle one. From three buyers up, no single buyer sets
  the count for others. Before the first complete answer it assumes five
  characters per token.
- A count that includes output the buyer did not receive, such as an unfinished
  tool call, is not used. The last count before it stands.
  [ADR 0068](0068-signed-request-options.md) adds what happens when a count is
  above what the delivered part can hold.
- The bill never exceeds the requested or quoted maximum, and passes the same
  declared-usage limits and overbilling check as any declared answer.
- Reasoning counts as delivered text. An unfinished tool call does not.
- Without delivered text the charge is zero.

A seller's saved bill decides every race. If the answer ended before the notice
arrived, the full bill stands. A signature is never undone: if it could not be
sent, it is sent again before another question.

Welcome credit has no notice. The seller reports a cut answer by the same rule.

## Measured estimate

The estimate was compared with 12 public tokenizers on documentation, code and
JSON in English and Spanish, and on one text in German, Chinese, Japanese,
Korean, Russian, Arabic, Hindi and Vietnamese.

| Answer                                      | Mean error | 5th to 95th percentile | Extremes      |
| ------------------------------------------- | ---------- | ---------------------- | ------------- |
| Stopped half way, learned from similar text | +1 %       | −14 % to +16 %         | −36 % / +25 % |
| Stopped half way, learned from mixed text   | −4 %       | −40 % to +33 %         | −70 % / +55 % |

An answer stopped at 99 % costs about 1 % less on average than the whole answer,
with extremes of −38 % and +22 %, so it costs about the same as letting it end.

## Consequences

- Both sides are paid and charged for what was delivered, and the next question
  runs on the same channel.
- A seller that confirms that the request has ended drops it on the next one
  ([ADR 0046](0046-next-request-releases-unsigned.md)), so the buyer keeps that
  channel. An earlier seller that still holds the request has its channel closed
  as in [ADR 0050](0050-payment-in-doubt-blocks-one-seller.md).
- An earlier seller refuses the notice protocol. The buyer then cuts the
  connection within a second, as an earlier buyer does.
- Once the buyer signs the last block of an answer, a stop no longer cuts the
  connection, and it never cuts one while a signed block waits for its text. A
  stop therefore never prevents the delivery of signed text.
- When the buyer's program or connection dies, nothing is signed or charged. A
  returning buyer sends the notice for that request before asking the seller for
  proof. Its new connections replace its own earlier ones, except one that
  serves a request it never stopped, so it does not wait for them to time out.
- Text already on its way when the user stops is delivered and paid.
- A client that disconnects from the local API stops the answer. It pays for the
  text its buyer received, even if the client asked for a complete response and
  read none of it.

## Alternatives considered

- A fixed rule on characters, computed alike on both sides. It charged 20 to 45
  % too little, which is unfair to the seller.
- Charging the reserved maximum. It charges for text nobody received.
- Paying while reading. It needs more signatures per answer; a later change can
  use the same billing rule.
