# ADR 0096: Compress large open block journals under the existing atomic writer

- Status: Proposed
- Date: 2026-12-28
- Owners: Gyblos maintainers
- Scope: Private storage for concurrent block sessions.

## Context

At 500 requests a single measured burst encodes over two GB of state across both
peers. Each approval updates the seller checkpoint, buyer intent, buyer
signature, seller acceptance and buyer acknowledgment. Other requests can change
the cumulative balance between two blocks of a stream. Recovery has to preserve
those boundaries and the evidence needed to attribute each charge.

## Decision

Keep the exclusive process lock, the serialized channel writer and the full
consistency check on every update. Validate against a private draft. For a
single block transition in a concurrent session, copy the maps, deep-copy the
affected request and block, and recursively freeze existing sibling rows. The
parser may reuse a frozen row only by object identity under its original key in
the immediately preceding validated record. Check membership, limits, bindings,
exposure and cumulative amounts across the whole record again. Deletion and
reordering affect only the new maps. Always parse changed rows, ordinary
updates, reopened journals and imported history in full. No cache survives a
restart. For progress, signing and verification return isolated copies of only
the requested row and the required channel fields. Never expose mutable journal
references.

For concurrent block sessions, let up to 16 adjacent initial holds share a
publication. Do not wait for a full group. Each entry consumes its own queue
slot. Seal the group when it starts or when another operation enters the queue.
Overlap read-only seller verification within the group. Recheck the chain read
at admission and apply successful rows in arrival order against the preceding
validated draft. Rejecting a row must not change that draft. An intervening
checkpoint, release or acknowledgment cannot join a group or be overtaken.

Grant execution only after publication. A failed publication denies all pending
grants while preserving individual refusals. On restart the last complete file
contains either all successful rows or none. A hold is not a signature. Never
group voucher issuance, acceptance or acknowledgment with another transition.

Serialize the logical journal under its existing 512 KiB budget, including the
existing rules for folding older payments. For an open block window with an
opening, starting at 16 KiB, encode the body using Zstandard level 1. The JSON
envelope contains the codec version, logical byte count, opening, base64 body
and a SHA-256 digest covering these values. Keep plain JSON if the envelope
saves no bytes. The physical file has the same 512 KiB cap. Extra compression
cannot admit a larger reservation. Keep sequential, small and closed sessions in
the plain format.

Read either format through the same store and inspection paths. Check the
envelope, bound the decoder window and output, check the reconstructed size and
pass the result through the normal session parser. Treat invalid state as
unavailable. The checksum detects accidental damage. Ownership, signatures and
chain verification remain necessary.

Publish a complete file with the existing write, sync, rename and directory sync
procedure. A failed publication poisons the handle. Do not expose a new voucher,
acceptance or acknowledgment before its durable step. An in-place append with a
separately written header would introduce a new crash boundary.

## Consequences

No protocol, price, public record or path changes. Earlier readers cannot use an
open compressed window. Close and verify it on a compatible version before
downgrading. Compression trades synchronous CPU time for fewer bytes written.
The five durable steps per approval remain separate. Grouping only reduces
publications of adjacent initial holds. Check
[group interruption and ordering](../../tests/channel-hold-publication.test.ts).
Compare uninstrumented latency and throughput separately from the
[cost profile](../channel-concurrency-lab.md#where-channel-time-goes). Check
restart and compaction using the
[storage tests](../../tests/channel-compressed-journal.test.ts).
