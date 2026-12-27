# ADR 0081: Measure cached input locally before pricing it

- Status: Proposed
- Date: 2026-12-27
- Owners: Gyblos maintainers

## Context

An engine that already read the start of a prompt skips it, and hosted providers
charge less for that part. A Gyblos offer has one input price, so a buyer pays
full price for cached text. The seller also dropped the count that the engine
reports, so nobody knew how often it happens.

A cached count declared by the seller cannot set a price. The buyer has no way
to check it, and a seller that reports zero keeps the discount.

## Decision

- An engine reports the input tokens it read from its cache through
  `onCachedInput` in the `Engine` port, apart from the usage of the answer. The
  count therefore never reaches a bill, a receipt, an observation or a buyer.
- An absent or impossible count is unknown, never zero, and the answer is served
  as before. Cache writes are not counted as cached.
- The seller adds the counts up by model and UTC day in `cached-input.json` in
  its own home, for 7 days, and `gyblos seller status` shows them. Nothing is
  uploaded. A failed write never changes an answer.
- The reading speed of an offer counts only the tokens that the engine really
  read. The time that Ollama reports excludes cached tokens, so counting them
  made the seller look faster than it is.
- A later discount will apply to text that the buyer already paid for with the
  same seller, because both sides can compute it. The measured share informs its
  size, not the bill of each request.

## Consequences

- Prices, offers and the wire protocol do not change.
- vLLM and SGLang report the count only with a flag that is off by default.
  Until the seller sets it, the share shows as not reported.
- The share is over all input, not over repeated text. A low share can mean that
  buyers send new text, not that the cache fails.
- An answer that fails is not measured. One that is cut early is measured only
  if its adapter keeps the input count, as the Anthropic one does.
- A corrected reading speed is lower for an Ollama offer whose prompts are
  mostly cached, so the offer refuses more long requests as too slow to read
  (`CONTROL_TOO_SLOW_TO_READ`), even when the engine would find them in its
  cache. The estimate stays conservative because a new buyer's prompt is not
  cached.
