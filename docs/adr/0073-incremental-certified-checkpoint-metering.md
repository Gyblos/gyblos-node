# ADR 0073: Incremental certified checkpoint metering

- Status: Proposed
- Date: 2026-12-25
- Owners: Gyblos maintainers

## Context

Paid block checkpoints certify only output prefixes whose tokenization cannot
change under a continuation. The first implementation found that frontier by
scanning and retokenizing the whole accumulated output for every engine fragment
or buyer checkpoint. Buyer verification also retokenized the immutable input
conversation at every checkpoint, and session-block validation re-encoded the
accumulated output merely to enforce its byte limit. All three costs are
quadratic in checkpointed output, while the wire, journal, price, recovery and
settlement contracts do not depend on where tokenization work is repeated.

A cached frontier is payment-critical only if it is exactly the frontier the
stateless certificate would return. The pinned Qwen tokenizer pipeline is NFC,
then the pinned regular-expression split, then ByteLevel BPE. The certified
frontier is deliberately conservative: it ends after an ASCII letter or digit
and before an observed ASCII space. At that point the regular expression cannot
continue the preceding piece across the space, NFC cannot compose across the
ASCII starter pair, the pinned added tokens contain no space, and BPE merges do
not cross isolated pre-tokenizer pieces. Counting each newly certified piece
once therefore counts the same token sequence as a full recount at that class of
frontier.

## Decision

Use an optional tokenizer-owned `stablePrefixTracker` for one logical checkpoint
stream. Every result must equal the stateless `stablePrefix` for the same text
and target. The tracker may cache certified frontier positions and exact
cumulative counts while output append-only grows. A targeted seller search
certifies newly observed pieces in order; an untargeted buyer checkpoint may
tokenize one contiguous span of adjacent certified pieces because the same
frontier proof makes their counts additive. If an interior count skipped by that
span is later needed, the implementation uses the exact stateless path rather
than guessing it. Prefix-coherent truncation after an interruption keeps the
exact cached prefix; divergent input rebuilds the tracker instead of reusing a
contradictory frontier. Terminal usage, sealed claims, settlement, recovery,
wire values and payment journals still use their existing exact paths.

Count the immutable input conversation once for a block request and thread that
validated count through seller generation and buyer checkpoint verification. The
input object is fixed for the request; output verification remains a recount of
the delivered output.

Account session-block output bytes incrementally from validated block deltas.
Every checkpoint delta is independently valid UTF-16 wire text without isolated
surrogates, so UTF-8 byte length is additive over concatenated deltas. The
aggregate output-byte limit and its failure behavior stay unchanged.

## Consequences

- Checkpoint CPU cost becomes near-linear in output size instead of quadratic,
  for both the seller's fragment loop and buyer checkpoint verification.
- A tokenizer that cannot prove the frontier invariant does not expose the
  tracker; callers then keep the existing stateless path.
- Incorrect caching would misprice output, so exact equivalence against the
  pinned Qwen artifacts is required evidence for every change to the tracker.
- Memory use grows by the cached output length and boundary positions for the
  duration of one request, bounded by the existing output limit.
