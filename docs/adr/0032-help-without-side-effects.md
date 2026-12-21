# ADR 0032: Answer help without reading state, the network or the update check

- Status: Accepted
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

Help was inconsistent across the `gyblos` commands. Some commands printed their
usage, others exited 1 with the whole usage or an uncaught parser error, and
`gyblos buyer setup --help` downloaded the pinned tokenizer. The release update
reminder ran before dispatch, so in a release build even `--help` could call the
network. A command with an option it does not accept could start its work before
refusing the option.

## Decision

Every command answers `--help` and `-h` before it is dispatched. The answer is
the usage lines that name that command, or the whole group's usage for a group
root, and it exits 0. Help reads no configuration, makes no network call, writes
no files and skips the update reminder. `--json` help writes one success
document whose `usage` field holds the same text. A help flag after `--` is an
argument, not a help request. An unknown command given a help flag prints the
root usage and exits 0; the command is not run. `buyer init` keeps its own help
text, which its tests pin, and answers help before any preflight, except that
its option check runs first: an unknown option with `--help` exits 1 with the
init usage. `setup` and `buyer setup` refuse an option they do not accept with
their usage line before they download the tokenizer or read the wallet. The
update reminder still runs for these non-help requests, as it does for every
command; only help skips it.

## Consequences

A command gets help from its usage line, so the usage text is the one source for
the help text; a command whose usage line is missing or does not begin with its
command words gets the whole group usage instead. A command that needs its own
help text is named in the buyer entry's ownership check, not in the generic
path. The root CLI keeps its own copy of the help flags, recorded as reviewed
literal sites, until a shared home for them exists; that is a follow-up.

## References

- [Help answer before dispatch](../../apps/node/src/cli-help.ts)
- [Entry short-circuit and update reminder order](../../apps/node/src/entry.ts)
- [Help table tests](../../tests/cli-help-consistent.test.ts)
- [Buyer setup and setup usage CLI case](../../tests/lab/cli-e2e-help.test.ts)
