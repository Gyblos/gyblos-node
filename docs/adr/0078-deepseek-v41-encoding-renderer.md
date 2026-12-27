# ADR 0078: Render DeepSeek V4.1 from its encoding reference

- Status: Accepted
- Date: 2026-12-21
- Owners: Gyblos maintainers
- Scope: DeepSeek V4.1 Flash recount metering.

## Context

At the pinned DeepSeek V4.1 Flash revision the model card says the release does
not include a Jinja chat template, yet a `chat_template.jinja` file is present
and describes itself as a port of `encoding/encoding.py`. The same card
documents `encoding.py` as the self-contained reference implementation. The
encoding is not a plain Jinja chat template: it preprocesses adjacent user and
tool turns, is span-aware, supports vision input, and renders chat mode with an
assistant header closed by `</think>`.

Recounted paid offers run with reasoning off. Coding agents buy this model with
tools, so tool definitions, calls and results must be counted as exactly as
text. Images and reasoning content would need a deliberate metering profile of
their own; accepting them without exact rendering would make the buyer's count
unauditable.

## Decision

- `deepseek-v41-v1` renders text and tool conversations in DeepSeek V4.1 chat
  mode (`thinking_mode=chat`), with the default beginning-of-sentence token and
  no reasoning effort prefix. Adjacent user turns merge into one user turn with
  blank-line separation, as the reference preprocessing does. Mid-conversation
  system messages, vision content and reasoning content fail closed.
- Offered tools follow the system text, or an empty system turn when there is
  none, as the Jinja port places them. Tool choice `none` leaves them out, as
  the Qwen3 profile does. Results join the next user turn in the order of the
  calls they answer. JSON is written as the reference's Python writes it: tool
  schemas from the values the seller sends, and call arguments from their JSON
  text, so key order, large integers and floats keep the reference's spelling.
- Input text, tool definitions, call arguments and tool results may not contain
  template-control tokens or markup that the tokenizer reads atomically,
  including DeepSeek special-token spellings, thinking tags, DSML markup,
  tool-result markup and image markup.
- The catalog pins `deepseek-ai/DeepSeek-V4.1-Flash-1214` at revision
  `1589ebaad349c28fa53ee02584ff0b48c1728522` and the SHA-256 of `tokenizer.json`
  and `tokenizer_config.json`. It does not pin or download the Jinja port for
  this profile. On a loopback engine the seller sends
  `chat_template_kwargs: { enable_thinking: false }`, and that port accepts it
  as the switch for the chat mode this profile renders. On a remote engine the
  operator turns thinking off.
- The authoritative `encoding.py` is vendored only as test evidence beside its
  MIT license, as a plaintext `.py.txt` fixture rather than executable owned
  source. Its pinned SHA-256, the artifact hashes, the reference renderings and
  the reference token counts live in
  `tests/fixtures/deepseek-v41-encoding-vectors.json` and
  `tests/fixtures/deepseek-v41-tool-vectors.json`.
- An answer with tool calls is counted as its text followed by the reference's
  call block, without the end-of-sentence token. The profile has no certified
  output prefix. DeepSeek V4.1 paid responses use whole-response verification.
  It does have a stream counter: its tokenizer always splits before a space that
  follows an ASCII letter or digit, and none of its added tokens contains a
  space, so the count up to that point is final and only the rest is counted
  again.

## Consequences

A buyer and seller can recount visible DeepSeek V4.1 input and output exactly
from public MIT artifacts instead of trusting provider-declared usage. The
implementation is one metering-profile renderer, not a mutable model branch;
another DeepSeek release or a richer input surface needs a new profile version
and fresh conformance evidence.

Rejecting template-control text refuses some harmless user messages, but it
prevents a buyer or seller from changing tokenization or role structure by
embedding atomic control tokens in ordinary text. The refusal is consistent with
the fail-closed metering boundary and can be relaxed only with a new audited
profile.
