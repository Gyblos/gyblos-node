# ADR 0081: Measure cached input locally before pricing it

- Status: Proposed
- Date: 2026-12-27
- Owners: Gyblos maintainers

## Context

An engine can reuse the start of a prompt. The original offer had one input
price and the seller discarded the engine's count. The first change measured
reuse locally, leaving prices, receipts and the wire protocol unchanged.

The original proposal deferred discounts until both peers could identify text
the buyer had already paid for. Repeated text alone cannot establish that it was
still in the engine's cache. A seller can also omit a real cache hit and collect
the regular rate. Neither token recounting nor signatures remove that trust
limit.

## Decision

Keep the local measurement and allow a discount for engine-reported reads only
when both peers negotiate it in the signed quote.

- The buyer asks for `cache_usage_v1`. A seller that accepts it signs the
  option, including any configured read rate in the quote. Without the option,
  the original price and result shapes stay in effect.
- The engine's final usage can include `cachedInputTokens`. A measured zero is
  distinct from an unknown count. Cache writes count as ordinary input. The
  buyer checks the bounds and [charge](../payment-sessions.md#cache-reads). The
  maximum always covers a cache miss.
- An answer cut before the engine reports its reads costs all its input at the
  quoted read rate. Stopping then never costs more than finishing. A finished
  answer without a measurement pays the regular rate.
- The seller keeps totals by model and UTC day in `cached-input.json` in its own
  home for seven days. `gyblos seller status` shows them. A failed write never
  changes an answer.
- The reading speed of an offer counts only the tokens that the engine really
  read. The time that Ollama reports excludes cached tokens, so counting them
  made the seller look faster than it is.

## Consequences

- The public listing keeps two prices. A negotiated individual read count can
  appear in [signed receipts](../receipts.md). The seven-day summary stays
  local.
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
