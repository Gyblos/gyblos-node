# ADR 0075: Incremental desktop archive saves

- Status: Proposed
- Date: 2026-12-26
- Owners: Gyblos maintainers

## Context

The desktop chat archive is one bounded canonical JSON document. Before this
change, every controller publication projected and validated the whole archive
in the renderer, serialized it once only to detect equality, sent the whole
document to the main process, validated it there again and serialized it again
for the private write. A one-character draft edit in a multi-megabyte archive
therefore cost tens of milliseconds in both processes, while the durable file
format, pin sidecar, generation ordering, restore behavior and crash semantics
did not need to change.

The document must remain whole: this decision does not introduce a journal, an
append-only format, compaction or a new durability window. A valid write still
replaces the same canonical archive bytes after the existing asynchronous
coalescing settles.

## Decision

Use generation-scoped incremental save payloads inside the desktop process
boundary. A payload either defines a conversation or message with a cache key
and a fully validated value, or references a cache key that the main process can
resolve to a value it has already validated in the same archive generation.
Unknown, malformed and redefined keys are rejected. Keys are not wire or disk
values and have no meaning across a renderer generation; loading the archive
resets the decoder cache.

The renderer keeps an identity cache over the controller's immutable-style
snapshots. Archive-relevant session and message objects, message models, tool
arrays and metric objects are frozen before their identity is trusted, while
runtime-only activity and run state are not frozen or archived. Unchanged object
identity can therefore reuse exact validation and byte measurements; semantic
reuse is limited to exactly equal archived content. Every new or changed value
is still parsed by the same archive validation rules.

The main process validates every full value in the payload, resolves references
only against the accepted cache or an earlier definition in the same payload,
applies the existing caps and generation/sequence ordering, and evicts entries
that are not reachable from the newest accepted archive. A key evicted by
deletion is unknown and must be defined again if that content is reintroduced.
The accepted payload still reconstructs the complete canonical archive in
memory.

Canonical message fragments are retained by the main process so the private
write can compose exactly the same bytes without revalidating or reserializing
unchanged messages. Pin inclusion or removal at write time follows the existing
sidecar and migration rules exactly. Restore, unsupported-payment migration,
conflict handling, close ordering and payment behavior are unchanged.

## Consequences

- Steady-state draft edits, no-op controller publications and small streaming
  changes scale with the changed conversation data rather than the whole
  archive, while the first save of a generation remains a full-archive cost.
- Renderer memory stays close to the live chat state; main-process memory grows
  by canonical serialized fragments bounded by the existing 16 MiB archive cap.
  This is the deliberate price of avoiding repeated full serialization.
- Durable writes still encode and write the whole archive, so write-settle time
  cannot become independent of archive size without a format or durability
  change. No such change is made here.
- Cache correctness is behavior-critical. Exact byte, pin, migration,
  generation-reset, eviction, malformed-reference, interruption and cap tests
  are required evidence for changes to this path.
