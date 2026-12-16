---
name: gyblos-payment-session-work
description: Payment-session implementation workflow for gyblos-node. Use when changing payment channels, payment sessions, renewal, settlement, recovery, paid routing, or payment-session wire, journal, buyer or seller composition behavior.
---

# Payment-session implementation work

Read [AGENTS.md](../../../AGENTS.md) first. It owns the repository and safety
rules; this procedure adds no permissions. Use the
[contributor workflow](../gyblos-contributor-workflow/SKILL.md) and
[PR workflow](../gyblos-pr-workflow/SKILL.md) for implementation, validation
and review.

This skill is navigation, not a second protocol specification. Do not use it as
a source for protocol semantics. If the owning sources below are incomplete or
disagree, stop and resolve that in the owning source before coding.

## Sources of truth

| Question                                               | Owning source                                                                                              |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Session lifecycle, paid routing and operator behavior  | [docs/payment-sessions.md](../../../docs/payment-sessions.md)                                              |
| Crash recovery and reconciliation                      | [docs/recovery.md](../../../docs/recovery.md)                                                              |
| Wire versions, canonical bytes, signatures and vectors | [packages/protocol/SPEC.md](../../../packages/protocol/SPEC.md) and `packages/protocol/vectors/`           |
| Package and module ownership                           | [docs/architecture.md](../../../docs/architecture.md#reusable-payment-session-composition) and `AGENTS.md` |
| Payment safety, privacy and unsupported behavior       | `AGENTS.md` and [docs/limitations.md](../../../docs/limitations.md#payments-and-recovery)                  |
| Test policy and acceptance evidence                    | [tests/README.md](../../../tests/README.md)                                                                |

Read the current files on the working branch, not memory or an old review.

## Ownership starting points

The architecture page owns this map; use these names only to find the current
module, and confirm any public export before editing:

| Concern                        | Starting point                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------- |
| Payment port                   | `@gyblos/protocol/payment-session`                                                     |
| Channel wire, parsing, digests | `@gyblos/protocol` batch channel and session blocks                                    |
| Iroh I/O and admission         | `packages/transport-iroh` batch client and server                                      |
| Financial session              | `@gyblos/payments-upto/batch-session`                                                  |
| Composition and recounting     | `@gyblos/node/batch-session`, `batch-buyer` and `batch-seller`                         |
| Buyer policy and paid routing  | `packages/buyer/src/session-startup.ts`, `session-manager.ts` and `session-routing.ts` |
| Execution and conversation     | `packages/inference`, with engine, metering and observation ports injected             |

Keep the protocol → core → inference/adapters → node → buyer → apps dependency
direction intact. If a change seems to require crossing that boundary, stop and
recheck `AGENTS.md` and the architecture page instead of adding the import.

## Before editing

1. Name the surface being changed: wire/parser/vector, financial port or store,
   seller admission/settlement, buyer pool/routing/renewal, composition,
   recovery/withdrawal, desktop/API presentation, or documentation only.
2. Define the smallest behavior change and its failing regression first. A
   documentation-only or workflow-only change needs no red/green product test;
   say so in the handoff.
3. Check whether the change is user-visible. Product behavior, commands, public
   data, privacy or operator steps update the owning repository docs and, when
   required by `AGENTS.md`, both docs-site languages in the same PR.
4. Keep paid inference on payment channels. Do not add or revive a per-request
   payment path.

## Payment safety boundaries

Uncertain payments block further calls until reconciled. Never bypass that
barrier by altering a journal or lock, replaying work, turning one financial
operation into a new one, or weakening admission, validation or recovery
blocking to make a feature or test pass. `AGENTS.md` and
[docs/recovery.md](../../../docs/recovery.md) own those rules; this skill only
points at them.

Use temporary homes and synthetic, unfunded signers for validation. Never read
or write a real `.local/`, use funded wallets, touch devnet, deploy, or run
`gate:*`, funding or other operational commands to validate a change.

## Wire, vector and persistence compatibility

- Use the SPEC version matrix to identify active and retired channels and the
  golden vectors that freeze their bytes. Existing golden vectors are evidence
  of compatibility, not fixtures to edit when behavior changes.
- Treat canonical JSON, signing domains, request/bill digests, ALPNs, wire
  parsing, error codes and cross-version rejection as compatibility-sensitive.
  A scoped wire change needs explicit versioning, vectors, parser coverage and
  upgrade/downgrade documentation in the owning sources.
- Treat journal and recovery records as financial evidence. Read
  [Failure and persistence boundaries](../../../docs/payment-sessions.md#failure-and-persistence-boundaries),
  [Upgrading and downgrading](../../../docs/payment-sessions.md#upgrading-and-downgrading)
  and [Reusable batch recovery](../../../docs/recovery.md#reusable-batch-recovery)
  before changing their schemas or writers, and preserve older state exactly as
  those sources require.
- When deciding what proves payment state, use the owning payment-session and
  recovery sources; do not infer a rule from a nearby transport, SDK or journal
  type.

## Focused tests

Pick the narrowest test files that cover the changed surface, then broaden when
the change crosses boundaries. Treat the table as starting points, not an
allowlist: search test names for the exact behavior before choosing the focused
set. Run one file with:

```sh
node --import tsx --test tests/<file>.test.ts
node --import tsx --test tests/lab/<file>.test.ts
```

| Surface                                              | Starting points                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wire, parser, canonical bytes or vectors             | `tests/batch-channel-vectors.test.ts`, `tests/batch-prepare-vectors.test.ts`, `tests/session-vectors.test.ts`, `tests/batch-stream-vectors.test.ts`, `tests/inference-tools-vectors.test.ts`, `tests/session-blocks-vectors.test.ts`, `tests/batch-legacy-vectors.test.ts`                                                |
| Session execution, billing, approval or conversation | `tests/batch-session.test.ts`, `tests/batch-conversation*.test.ts`, `tests/batch-streaming.test.ts`, `tests/batch-stream-protocol.test.ts`                                                                                                                                                                                |
| Block checkpoints, sealing or resume                 | `tests/session-block*.test.ts`, `tests/batch-block*.test.ts`                                                                                                                                                                                                                                                              |
| Long paid requests, deadlines or progress            | `tests/session-long-*.test.ts`                                                                                                                                                                                                                                                                                            |
| Buyer pool, routing, renewal or uncertainty          | `tests/batch-pool*.test.ts`, `tests/session-pool-*.test.ts`, `tests/batch-session-renewal.test.ts`, `tests/session-renewal-pool.test.ts`, `tests/session-uncertainty.test.ts`                                                                                                                                             |
| Financial store, settlement or withdrawal recovery   | `tests/x402-upto-withdraw*.test.ts`, `tests/batch-opening-recovery.test.ts`, `tests/buyer-withdraw-*.test.ts`                                                                                                                                                                                                             |
| Crash, lock and opening recovery                     | `tests/batch-opening-recovery.test.ts`, `tests/lab/batch-opening-absence*.test.ts`, `tests/lab/batch-recovery*.test.ts`, `tests/lab/batch-buyer-recovery.test.ts`, `tests/lab/batch-pool-recovery.test.ts`                                                                                                                |
| Native/product paid-session acceptance               | `tests/lab/batch-session-native.test.ts`, `tests/lab/paid-conversation-startup.test.ts`, `tests/lab/paid-session-streaming.test.ts`, `tests/lab/http-multiseller-acceptance.test.ts`, `tests/lab/session-block-native.test.ts`, `tests/lab/session-block-iroh-native.test.ts`, `tests/lab/session-renewal-native.test.ts` |
| Native payment-channel program evidence              | `tests/lab/batch-session-native.test.ts`                                                                                                                                                                                                                                                                                  |
| Opt-in certified-prefix tokenizer evidence           | `tests/lab/session-block-tokenizer.test.ts`                                                                                                                                                                                                                                                                               |

Use `tests/README.md` to interpret acceptance evidence. A skipped native or
tokenizer case proves nothing; report it as skipped. Product validation uses
temporary homes and local synthetic services only.

## Required validation and handoff

For a behavior change, record the focused regression failing before the fix and
passing after it. While iterating, `pnpm test:changed` runs the tests covering
the change. Before handoff, run `pnpm typecheck` and the suite the change lives
in; the gate is then hosted CI green on the exact head the founder approves
(`AGENTS.md`), with a full local `pnpm check` optional for a normal pull request
and required for a stacked child pull request. Report the exact counts of
`pnpm test`, `pnpm test:lab` and `pnpm tooling:test` from the run you or CI
performed, plus lint warnings compared with `develop`, unverified areas and
every safety limit. Green tests never authorize a payment, deploy or merge.

## Editing this skill

The canonical skill lives at
`.agents/skills/gyblos-payment-session-work/SKILL.md`. Never edit the
`.claude/skills/gyblos-payment-session-work` mirror directly. In a checkout
that keeps symlinks, the mirror follows the canonical file automatically; in a
checkout with materialized copies, refresh the mirror only through
`pnpm skills:materialize:replace` after reviewing the drift. Always run
`pnpm skills:check` after changing this skill.
