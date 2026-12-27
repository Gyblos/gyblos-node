# ADR 0079: Every recounted model accepts tools

- Status: Accepted
- Date: 2026-12-27
- Owners: Gyblos maintainers
- Scope: recount metering profiles and the Qwen3.6 profile.

## Context

[ADR 0076](0076-metering-profile-tokenizer-pins.md) let a metering profile
declare that it cannot render tools. `qwen36-text-v1` did, so a seller of
`qwen3.6-35b-a3b` refused every request with tools although its engine served
them. Models with declared usage accept tools on every engine. Pinning a
tokenizer therefore took a feature away from the model, and coding agents, which
always send tools, could not use it.

## Decision

- Every model Gyblos offers accepts tools. A model gets a pinned tokenizer only
  with a renderer that counts tool definitions, calls and results. The profile
  specification has no switch for tools, the renderer must supply `output`, and
  `tests/recount-profile-tools.test.ts` fails for any profile whose count leaves
  out a tool definition, call or result.
- `qwen36-v1` replaces `qwen36-text-v1`. It renders the tool branch of the
  pinned `chat_template.jinja` with thinking disabled: definitions before the
  system text, calls as `<function=...>` and `<parameter=...>` markup, and
  results inside one user turn, in the order they were sent. JSON is written as
  Python writes it: tool schemas from the values the seller sends, and call
  arguments from their JSON text.
- Tool choice `none` leaves the definitions out, as the other profiles do.
- Definitions, call arguments and results may not contain template-control
  tokens. An argument name is checked together with the `>` the template writes
  after it, because `<|im_end|` followed by that character is a control token.
- No recounted profile refuses text only because it sits between `<|` and `|>`;
  each names its control markers of that form. `qwen3-v1` keeps its name
  although it now accepts more text, an exception to ADR 0076: its counts for
  text it already accepted do not change, and a new name would not stop an older
  buyer from refusing the answer.
- An answer with tool calls is counted as its text, untrimmed, followed by the
  calls, so the count never leaves out delivered text. An answer whose call
  arguments carry a control token is refused as an invalid answer, not charged
  on a paid channel, and counts toward the buyer's unpaid budget once text was
  sent.
- `tests/fixtures/qwen36-tool-vectors.json` records the renderings and token
  counts of the Hugging Face reference.

## Consequences

Adding a recounted model takes more work, because its tool format must be
implemented and checked before it can be pinned. Until then the model keeps
declared usage, with tools.

The artifact directory is named after the profile, so a machine that prepared
Qwen3.6 with an unreleased build must run
`gyblos tokenizer --model qwen3.6-35b-a3b` again. Buyer and seller need the same
release for paid Qwen3.6 requests.
