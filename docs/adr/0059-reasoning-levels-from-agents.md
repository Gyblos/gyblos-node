# ADR 0059: Translate agents' reasoning levels and use the closest lower one

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

Coding agents ask for more levels than an offer can list: Claude Code, Codex and
Pi can send `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, and an
offer lists only `off`, `low`, `medium` and `high`. Most sellers offer only
`off`. Refusing every level that no seller offers would stop agents that work
today, and Claude Code sends a level with every request.

## Decision

- `none` is `off`, `minimal` is `low`, and `xhigh` and `max` are `high`.
- When no seller offers the level, the buyer uses the closest lower one, down to
  `off`. It never uses a higher one, because reasoning is billed as output.
- A lower quote never wins while a seller at a closer level may still answer. If
  that seller stays silent for the whole quote window, the buyer selects once
  more without it, and then once at `off`. If the sellers asked at a level all
  refuse to quote (busy, at their request limit, no tools, level no longer
  served), it goes straight to the selection at `off`, because they can fill
  every candidate slot and hide a seller that answers without reasoning. Nothing
  has been paid or sent by then. A pinned seller is never asked again this way.
- A seller with an answer counted as inflated
  ([ADR 0062](0062-stop-an-overbilling-seller-for-an-hour.md)) gives way only to
  one at the same or a closer level, until it is stopped.
- An answer to a request that named a level reports the level used in
  `gyblos_reasoning_level`. It is the level of the signed quote, not proof that
  the model reasoned. The command line prints it.
- A free or welcome-credit answer is always at `off`, since neither path carries
  reasoning ([ADR 0023](0023-reasoning-delivered-output.md)).
- So is an answer from a model whose tokens the buyer recounts (the catalog's
  Qwen3 models): a level listed for one is ignored, so it can't displace the
  sellers that serve it.
- A seller sends its provider a thinking budget of a quarter (`low`), half
  (`medium`) or three quarters (`high`) of the request's answer limit. At 4096
  tokens these are the 1024, 2048 and 3072 of
  [ADR 0027](0027-per-offer-reasoning-levels.md); at 32,768, 8192, 16,384 and
  24,576.
- An answer with reasoning can be as long as one without, and is shortened the
  same way when the money or the context does not allow it
  ([ADR 0057](0057-long-paid-answers.md)). Within 4096 tokens, reasoning would
  leave too little for the tool calls that agents write.
- A question with reasoning reserves the most it can cost, like any other
  ([ADR 0014](0014-question-reserve-at-seller-prices.md)), instead of the
  configured maximum. Reasoning counts within the output limit, and the buyer
  refuses a bill above it. With the old reserve, each answer with reasoning
  would have needed a new channel.
- The settings Gyblos writes for Claude Code, Pi and OpenCode send the level the
  user picks in the agent. Codex sends its level without a setting.

## Alternatives considered

- Refuse a level that no seller offers. Rejected: agents that work today would
  fail against sellers that offer only `off`.
- Use the closest level in either direction. Rejected: a higher level costs more
  than the user asked for.
- Fixed token budgets. Rejected: a budget sized for a long answer uses up a
  short one, and one sized for a short answer is small for a long one.

## Consequences

- Claude Code asks for `high` and Pi for `medium` unless the user chooses
  another level (Codex and OpenCode ask for none), so an answer can cost more
  once sellers offer those levels. The quote's maximum still bounds it.
- When the money left shortens an answer to about 4096 tokens, `high` leaves
  about 1024 of them for the text and the tool call.
- The closest level wins over the seller a conversation already uses. When that
  seller offers only `off` and another offers the level, the conversation can
  move and open another channel. A free seller only offers `off`, so a buyer
  that allows paid answers can pay for one it used to get free. Asking for `off`
  avoids both.
- When the paid seller of a level refuses before anything is sent, the question
  goes to a free seller at `off` if there is one, and waits for it while it is
  busy, at its request limit or still closing its last connection. This covers a
  wallet, continue limit or channel that cannot pay, a replacement that needs
  consent (`ask`, `stop` or `automatic = false`), and a channel step that fails
  before anything is sent, such as a wallet that cannot be read on the network.
  Agents that work today with an empty wallet keep working. A failed or returned
  channel opening stays an error: a deposit was already attempted, and the API
  key may still hold its reservation.
- A short wallet tries the free seller before idle channels are closed. Only
  when the deposit of a stopped seller can help
  ([ADR 0016](0016-free-idle-deposit-for-new-seller.md)) does the buyer free it
  before it tries the free seller, so the question gets its level and does not
  wait for a busy free seller. If a deposit is still being freed for an unpinned
  question, the buyer asks once for a quote of a free seller, without waiting;
  if there is none, the error stays, because the next try can be paid. A free
  seller that gave its quote and then refuses the question gives the final
  error, because it may have received the question. Rejected for a stopped
  seller: the free seller first, because its wait uses the time the close needs.
- When the free seller does not answer either, the buyer reports the first
  refusal with its details, such as the address to fund, or a changed price when
  the new quote for a freed deposit is dearer. If a seller that may be free was
  silent, busy, at its limit, or failed in any other way, or is left out for a
  while, that error is a 503 that agents retry, not a 402, because the next try
  can be answered for free. Only a seller that says it has no tools, or that it
  is too slow for the question, does not count. The buyer cannot know the price
  of a seller it did not reach, so a paid seller that is away has the same
  effect: an agent with an empty wallet can retry a few times before it shows
  the error. If the question is too long for the free seller, the buyer says
  that instead, so that an agent can compact it.
- When another seller with an open channel is busy too, the buyer waits for both
  and takes the first that can answer, and closes no idle channel. If neither
  does in time, the wallet's refusal is a 402, as for a question without a
  level.
- `on_busy = "wait"` and `"reject"` also apply when the paid seller of a level
  is busy after it gave its quote: the buyer waits or stops, even with a free
  seller available. A seller that is busy when asked for the quote does not stop
  the question while another seller can answer it.
- A free seller that is still answering another question of the same buyer is
  waited for up to the usual busy limit, about two and a half minutes.
- Sellers that list a level and stay silent can delay an answer by up to two
  selections, each about 3 seconds, or about 13 when a remembered seller does
  not connect. Each silent seller is then left out for a while. While the buyer
  looks for a free seller, one connection that does not finish closing can add
  about 10 seconds.
- A budget in tokens that a client sends only selects a level. The seller's
  budget can be larger than the client's number.
- The budgets are not yet validated against live providers. That needs a paid
  run, which is an operational action outside this record.
