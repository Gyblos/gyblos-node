# ADR 0019: Hosted thinking models turn thinking off only by an offer's opt-in

- Status: Superseded by [ADR 0024](0024-per-offer-reasoning-levels.md)
- Date: 2026-12-18
- Owners: Gyblos maintainers

## Context

An `openai` offer on a hosted provider sent no thinking switch, so a model that
thinks by default (Qwen3 hybrids on Alibaba Model Studio's compatible mode)
billed its hidden reasoning in `completion_tokens` while the delivered text held
none of it. A declared offer's output check then flagged an honest seller as
overbilling (#1372). Only the seller's own loopback server got the
`chat_template_kwargs` switch (ADR 0001 keeps provider defaults from enabling
reasoning that a recounted bill does not cover; the offer already declares
`reasoning = ["off"]`).

Hosted providers may refuse an unknown request field, and the switch names
differ by provider, so the seller cannot assume one. Alibaba's deep-thinking
documentation (https://help.aliyun.com/en/model-studio/deep-thinking) documents
`enable_thinking` for the OpenAI-compatible API on its hybrid models, and says a
thinking-only model cannot turn thinking off.

## Decision

An `openai` engine may set `disable_thinking = true`. The seller then adds
`enable_thinking: false` at the top level of each request. A hosted engine gets
no other new field; a loopback server with a recounted Qwen3 model also keeps
its existing switch. The field is off by default and is refused on other engine
kinds. The overbill guard and its 2x ratio are unchanged.

## Consequences

- Hosted thinking models stop billing hidden reasoning only when their operator
  sets the field, and only for a provider whose API accepts it.
- A provider that refuses the field refuses the request; the operator removes
  the field to restore the old request shape.
- Usage accounting does not change: a seller that keeps thinking on still
  reports hidden reasoning as before, and the seller guide says so.
