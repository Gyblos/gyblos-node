# ADR 0056: Translate agents' reasoning levels and use the closest lower one

- Status: Proposed
- Date: 2026-12-24
- Owners: Gyblos maintainers

## Context

Coding agents ask for more levels than an offer can list: Claude Code, Codex and
Pi can send `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, and an
offer lists only `off`, `low`, `medium` and `high`. Most sellers offer only
`off`. Refusing every level that no seller offers would stop agents that work
today, and Claude Code sends a level with every request.

## Decision

- `none` is `off`, `minimal` is `low`, and `xhigh` and `max` are `high`.
- When no seller offers the level, the buyer uses the closest lower one, down to
  `off`. It never uses a higher one, because reasoning is billed as output.
- An answer to a request that named a level reports the level used in
  `gyblos_reasoning_level`. The command line prints it.
- A free or welcome-credit answer is always at `off`, since neither path carries
  reasoning ([ADR 0023](0023-reasoning-delivered-output.md)).
- A seller sends its provider a thinking budget of a quarter (`low`), half
  (`medium`) or three quarters (`high`) of the request's answer limit. At 4096
  tokens these are the 1024, 2048 and 3072 of
  [ADR 0027](0027-per-offer-reasoning-levels.md).
- The settings Gyblos writes for Claude Code and Pi send the level the user
  picks in the agent.

## Alternatives considered

- Refuse a level that no seller offers. Rejected: agents that work today would
  fail against sellers that offer only `off`.
- Use the closest level in either direction. Rejected: a higher level costs more
  than the user asked for.
- Fixed token budgets. Rejected: a budget sized for a long answer uses up a
  short one, and one sized for a short answer is small for a long one.

## Consequences

- Claude Code asks for `high` and Pi for `medium` unless the user chooses
  another level, so an answer can cost more once sellers offer those levels. The
  quote's maximum still bounds it.
- A budget in tokens that a client sends only selects a level. The seller's
  budget can be larger than the client's number.
- The budgets are not yet validated against live providers. That needs a paid
  run, which is an operational action outside this record.
