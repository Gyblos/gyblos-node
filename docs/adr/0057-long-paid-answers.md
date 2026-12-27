# ADR 0057: Paid answers of up to 32,768 tokens

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

A paid answer was limited to 4,096 tokens. A coding agent that writes a longer
file does it in one tool call. The engine stopped in the middle of the call, the
seller took the unfinished call for a broken engine, and the agent received "the
seller's engine is unavailable" and stopped. Codex, OpenCode and Claude Code all
did.

Sellers and buyers of earlier releases keep running. An earlier seller refuses a
paid request of more than 4,096 tokens, and its catalog does not say which
release it runs.

## Decision

The founder approved the design for 0.1.0-beta.20.

- **Limit.** A paid answer may have up to 32,768 tokens. The bytes and events a
  stream may carry grow with the answer the request asks for. A request for at
  most 4,096 tokens keeps its bytes and limits.
- **Asking.** A quote request for more than 4,096 tokens carries
  `longAnswer: true`. An earlier seller refuses the unknown field before any
  payment; the buyer asks it again for 4,096 tokens, does not count a failure,
  and remembers the refusal for ten minutes. The memory ends by time because the
  buyer cannot see that the seller was updated.
- **Fitting.** The answer is shortened before the question is refused: to the
  room the context leaves, and to the money the person's limit, the open channel
  and the wallet leave, never below 4,096 tokens for money. Automatic selection
  first looks for a seller with room for 4,096 tokens, or for the answer when it
  is shorter, and uses a fuller one only when no other is left.
- **Several questions at once.** A long answer may reserve everything its
  channel still holds, because a channel answers one question at a time: the
  others wait for the turn, not for the money. When the turn comes and the quote
  no longer fits, the buyer asks for a new one for what remains, and only then
  for 4,096 tokens, before it replaces the channel, asks the person or refuses.
  The limit of an API key is different: it is shared by channels that answer at
  the same time, so a long answer leaves in it 4,096 tokens for each other
  question that runs at once. One that still does not fit waits in line
  ([ADR 0058](0058-questions-of-one-buyer-wait-in-line.md)).
- **Stored 4,096.** Earlier releases wrote `max_tokens = 4096` in the buyer
  settings without asking. On the paid path of the local endpoint it counts as
  the default and not as a choice. The limit of money per answer is unchanged
  and always wins.
- **Cut calls.** A tool call cut at the answer limit ends as an answer cut by
  length. The buyer pays the input and the text it received: recounted with the
  model's tokenizer, or, on a declared offer, the share of the provider's count
  that is text, at least one token for every 32 bytes and at most the likely
  count of that text ([0061](0061-count-tokens-by-kind-of-text.md)). The share
  weighs the text and the arguments with the count the buyer uses to check a
  declared bill, because numbers or base64 can take more tokens per letter than
  prose. It does not charge the arguments, which never arrive, but the split is
  an estimate. In the texts measured with six tokenizers, the middle case costs
  about 1.0 times its real count, and more than nine of every ten cost between
  0.6 and 1.4 times. A short text before a long run of digits can cost about
  half. In unusual calls it can fall further, but never under one token for
  every 32 bytes. Text in Russian, Greek, Hebrew, Arabic, Hindi, Thai,
  Vietnamese or a rare script goes above 1.4 times its real count more often
  than the rest, and text made mostly of capitals or signs can too. The highest
  case measured, a short text in Burmese, cost between five and six times its
  real count. A free answer cut by length returns nothing to the daily limits,
  and welcome credit pays the same share as a paid answer, and nothing when no
  text arrived. If the connection drops while the last fragment is sent and the
  final count came with it, the credit pays that count within the limits of a
  declared bill.
- **Time.** An engine that gives no first sign keeps the limit of 170 seconds.
  Once it has begun, a paid request with tools allows a silence of 25 ms per
  requested token, and the seller keeps sending the progress frame that earlier
  buyers already read. Ten seconds before the request's own deadline, the seller
  stops the engine and delivers what was written, cut by length. The same
  happens shortly before the channel expires. If nothing was written, the seller
  declines the request, so neither side keeps money reserved. A request of the
  former size, at most 128 output tokens and 64 KiB, keeps its deadline.
- **Unpaid answers.** In the seller's count of unpaid time per buyer, an answer
  weighs its duration, or 75 seconds for every 4,096 output tokens it delivered
  when that is more, never below 75 seconds nor above 300.

## Alternatives

- **A new protocol version.** It would split sellers and buyers for a change
  that one optional field expresses.
- **A field in the catalog.** Earlier buyers refuse a catalog with a field they
  do not know, so updated sellers would disappear for them.
- **Sending pieces of a tool call as they are written.** The seller checks a
  call against the offered tools before the buyer signs for it, and an agent
  could run part of a call that never completes.

## Consequences

- An agent that sends no limit asks for up to 32,768 tokens, so a question
  reserves more of the deposit than before. It is charged only for what it used.
- A question to an earlier seller asks for its price once more, at most every
  ten minutes for each seller.
- Tool call arguments stay within 64 KiB. A longer call ends as cut by length.
- An engine that stops responding in the middle of an answer with tools is
  noticed later than before.
