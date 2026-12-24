# ADR 0027: Per-offer reasoning levels and the thinking switch

- Status: Accepted
- Date: 2026-12-18
- Amended by: [ADR 0059](0059-reasoning-levels-from-agents.md), for the thinking
  budgets
- Owners: Gyblos maintainers

## Context

ADR 0019 let an `openai` engine send `disable_thinking = true` to turn thinking
off on a hosted provider. That is the only thinking control an operator had, and
it cannot express a level: a request for `reasoning_effort` or a provider's
reasoning option has no place to go. ADR 0023 delivers reasoning as bounded
output on the paid stream, so a seller can now serve a non-`off` level once an
operator names one.

Each provider switches thinking with a different field. A hosted provider with
Alibaba-style switches takes `enable_thinking` and a `thinking_budget`; a local
server behind a chat template takes `chat_template_kwargs` and a
`reasoning.effort`. One boolean cannot describe both.

## Decision

- An `openai` engine names its switch with `thinking`, one of two values:
  - `enable_thinking`: `enable_thinking: false` when the level is `off`;
    otherwise `enable_thinking: true` with `thinking_budget` for the level. For
    a hosted provider whose API accepts these fields.
  - `chat_template`: `chat_template_kwargs.enable_thinking` (true unless the
    level is `off`) and `reasoning.effort` (`none` for `off`, otherwise the
    level). For a local server behind a chat template.
- The budgets are `low` 1024, `medium` 2048 and `high` 3072 tokens for an answer
  limit of 4096 tokens. [ADR 0059](0059-reasoning-levels-from-agents.md) makes
  them a share of the request's answer limit.
- A non-`off` level on an `openai` offer without `thinking` is refused at
  configuration (`REASONING_NEEDS_THINKING` at `offers[i].reasoning`). `off` on
  such an offer is allowed and sends nothing: the operator asserts the model
  does not think by default, as before.
- A recounted model with a pinned tokenizer stays `off`-only, because its token
  count cannot include reasoning. A recounted local model keeps the
  `chat_template` switch for `off`, as it did before, so its template still
  turns thinking off.
- `disable_thinking` is removed. A config that still names it is refused with
  `REMOVED_KEY` at its path. The issue names the exact replacement: `thinking`
  on the engine and `reasoning = ["off"]` on the offer. The key is interim (ADR
  0019); its tests and documents are deleted with it.
- `anthropic` and `ollama` engines keep refusing a non-`off` level.
- Release order: no declared offer may be configured with a non-`off` level
  before the billing change that bills streamed reasoning as declared output is
  released.

### Generation timeout

`TIMEOUTS.generation` (90 s) is an idle timer, not a deadline for the whole
answer. Each provider event refreshes it, and reasoning events now refresh it
through the same path as text. The buyer's own wait (120 s, `TIMEOUTS.buyer`)
and the seller's request deadline (180 s) both sit above it, and a quote lasts
24 hours. The value is kept. A model that thinks without streaming anything for
longer than 90 s still ends in `ENGINE_TIMEOUT`, which is the same as before
this change.

## Alternatives considered

- Keep `disable_thinking` and add a second boolean for levels. Two keys would
  have to agree, and neither could express a provider's budget.
- One switch that every provider reads. The providers differ in field names and
  in what they accept, and a strict provider refuses unknown fields.
- Send the switch for every `openai` offer by default. It would change requests
  that operators already run, and it would turn thinking on for models that do
  not accept it.

## Consequences

- Operators who used `disable_thinking = true` change it to
  `thinking = "enable_thinking"`. The seller refuses the old key with its
  replacement, so no request changes silently.
- A hosted provider that rejects `enable_thinking` or `thinking_budget` refuses
  a request that names a non-`off` level. The operator sees the provider's error
  and does not configure that level.
- The `chat_template` switch on a hosted provider is only as good as that
  provider's handling of `chat_template_kwargs` and `reasoning.effort`; the
  operator checks it before naming the switch.
- The budgets (1024, 2048, 3072) are not yet validated against live providers.
  Validation needs a paid run, which is an operational action outside this ADR.

## References

- [ADR 0019](0019-hosted-thinking-off-opt-in.md), superseded by this record.
- [ADR 0023](0023-reasoning-delivered-output.md), the delivered-output contract
  and its release order.
