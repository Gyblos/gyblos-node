# ADR 0076: Key recount tokenizers by metering profile

- Status: Accepted; its accepted-input capability and text-only Qwen3.6 profile
  are superseded by 0079
- Date: 2026-12-21
- Owners: Gyblos maintainers
- Scope: catalog tokenizer pins, local recount artifacts and payment-session
  metering.

## Context

The first recounted models were the Qwen3 hybrid family. They share one public
`tokenizer.json` and `tokenizer_config.json`, and their chat template is
embedded in the tokenizer configuration. Adding another open-weight model is not
only a matter of downloading another tokenizer: a tokenizer artifact is
meaningful only with the chat-template renderer and unsupported-input rules that
interpret it.

Qwen3.6 publishes `chat_template.jinja` as a separate artifact. Its template has
vision, tool and reasoning branches, while the first recount support for it is
text-only with thinking disabled. Buyer sessions can overlap, and one reusable
channel can serve quotes for different models, so one mutable process-wide
tokenizer is not a safe or auditable composition point.

## Decision

- Every recountable catalog model pins its tokenizer repository and revision,
  the SHA-256 of `tokenizer.json` and `tokenizer_config.json`, the SHA-256 of a
  separate chat template when the model publishes one, and a metering profile.
- A metering profile names one renderer and one exact artifact set. Models may
  share a profile only when every pinned artifact hash is identical. A renderer
  or artifact-set change uses a new profile version rather than redefining the
  old one.
- Metering-profile specifications own renderer identity, artifact layout,
  accepted input and certified output capabilities. Product composition reads
  those capabilities from the profile specification rather than repeating
  per-profile branches in the tokenizer adapter, artifact cache or model policy.
- Local artifacts are isolated by metering profile. The original shared Qwen3
  layout remains the legacy root for compatibility; later profiles use
  subdirectories. Readers verify every pinned artifact hash again after
  installation because a set of files is not installed atomically.
- A quote's model selects the meter for each paid execution explicitly. Shared
  cache entries are keyed by metering profile, not by mutable global state.
  Production payment hosts look meters up synchronously after asynchronous
  preflight and pass no second fallback meter. A profile that was not prepared
  is a fail-closed placeholder. Declared quotes never invoke it, and the
  execution input boundary rejects a quote whose declared or recounted mode does
  not match the model's pinned-tokenizer support.
- `qwen36-text-v1` renders text-only conversations with thinking disabled. Tool
  definitions, tool turns, vision content, reasoning content and template
  control input fail closed, including atomically tokenized
  `<tool_call>`/`<tool_response>` markup even when the upstream template would
  render that markup inside a user turn. The profile has no certified output
  prefix yet, so its paid responses use whole-response execution even on a
  channel that supports blocks for another profile. It does have a stream
  counter: its tokenizer always splits before a space that follows an ASCII
  letter or digit, and none of its added tokens contains a space, so the count
  up to that point is final and only the rest is counted again.
- Hugging Face golden vectors are conformance evidence for each renderer. They
  record the pinned revision, artifact hashes, generator versions and settings.
  Reference cases that upstream accepts but the fail-closed input rules reject
  are negative conformance cases, classified with `profileAccepted` and
  `profileError` in the vector data rather than in test code.

## Consequences

Adding a recountable model that uses an existing renderer is data plus
conformance evidence: pin its artifacts, choose the matching metering profile
and extend that profile's vectors. A model whose template semantics differ is a
deliberate renderer implementation and profile-version change, reviewed as
product code rather than scattered through metering conditionals. A model cannot
accidentally be recounted with another model's template.

Qwen3.6 pays for verified visible input and output but does not use block
checkpoints. A long Qwen3.6 response therefore uses the whole-response path,
with the exposure limits that path already has. When certified output boundaries
or tool rendering are implemented, they need a new metering-profile version and
new conformance evidence.

The artifact cache can hold more than one large tokenizer when a buyer or seller
uses models from different profiles. That memory and disk cost is accepted in
exchange for isolation and exactness.
