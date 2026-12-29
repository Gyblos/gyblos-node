# ADR 0082: Recount Qwen4 with control and data segments

- Status: Accepted
- Date: 2026-12-21
- Owners: Gyblos maintainers
- Scope: the Qwen4 catalog tokenizer pin, renderer and local recount artifacts.

## Context

Qwen4's reference chat encoder is segment-aware. Protocol scaffolding is encoded
with control-token recognition while message text, tool schemas, arguments and
results are encoded as data so control-shaped text cannot forge a turn. The
compatibility chat template renders a similar string, but its documentation
states that tokenizing that rendered string does not reproduce the reference
token IDs, especially for control-shaped user text.

The exact reference implementation uses `encoding_qwen4.py` with the tiktoken
model at the repository root. The same repository publishes a Hugging Face
compatibility tokenizer under `tokenizer-compat/`; its byte-pair encoding
matches the reference data encoding when the compatibility artifact's added
control tokens are not recognized inside data text. Downloading both tokenizers
would duplicate a large artifact without giving the product another renderer.

## Decision

- `qwen4-35b-a3b` pins the `tokenizer-compat/` tokenizer, configuration and chat
  template at one repository revision. The pin records that artifact directory
  so preparation downloads the files from their published location while storing
  them in the profile-owned local layout.
- `qwen4-v1` renders a conversation as control/data segments rather than as one
  flat string. Segments that are exactly one pinned added control token count as
  one token; all other segments count with the compatibility byte-pair encoding
  after its added-token table is removed in memory.
- The profile fixes reasoning effort to `off`, matching the execution boundary
  that recounts only visible output with reasoning off. It inserts the fixed
  reasoning-off system instruction, preserves system and user whitespace,
  applies the reference assistant outer-whitespace normalization, and ends in
  the reference empty think prefill.
- Tool definitions follow the reasoning instruction in the first system turn,
  and calls and results are written as the reference encoder writes them, with
  consecutive results in call order. Tool choice `none` counts no definitions.
  Tool schemas, names, arguments and results are data segments.
- Control-shaped text in any message, tool definition, argument or result is
  accepted and counted as data because that is the reference anti-injection
  behavior. The marker refusal of the flat-string profiles does not apply.
- Multimodal content, reasoning history and malformed tool conversations fail
  closed.
- An answer counts its text and its tool calls. The profile counts streams but
  certifies no output prefix, so paid responses use whole-response execution.
- Conformance vectors record the compatibility artifact hashes and the hashes of
  the upstream reference tokenizer and encoder. Their cases cover exact segment
  structure and token counts, including tools, control-shaped content,
  whitespace behavior and negative cases upstream accepts but this profile
  rejects.

## Consequences

Exact Qwen4 recounting is possible without per-request access to the reference
implementation or a second runtime tokenizer. The segment boundary is explicit
product evidence instead of an accidental string concatenation detail. Adding
multimodal, reasoning or certified-output support requires a new metering
profile version and fresh reference vectors.

The count is the reference encoder's. A server that tokenizes the compatibility
template as one flat string can use a different number of tokens for text that
looks like a control marker, and can read that text as a real turn boundary.

The artifact pin's directory field is generic profile data, not a Qwen4-only
download branch. Buyers and sellers that lack this profile reject its
incompatible paid requests rather than falling back to a flat-template count.
