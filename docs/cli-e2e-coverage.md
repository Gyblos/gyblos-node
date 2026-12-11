# CLI end-to-end coverage

Every `gyblos` command, seller and buyer, ships with an end-to-end test or a
reviewed exception. `pnpm cli-e2e:check` enforces this, and also that the
dispatch compares command-line arguments only with named constants. It runs in
seconds, without the end-to-end suites, locally and in the `cli-coverage` job of
[.github/workflows/ci.yml](../.github/workflows/ci.yml).

## The rule

A new command, or a new subcommand, lands with one of two things:

- a case in a `tests/lab/cli-e2e-*.test.ts` file that runs the command through
  the CLI harness (`tests/support/cli-e2e-*.ts`), or
- an explicit exception in
  [tooling/cli-e2e-coverage-manifest.ts](../tooling/cli-e2e-coverage-manifest.ts)
  with a kind and a reason that says why no end-to-end test runs it.

A new flag that changes behavior is covered by the command's end-to-end case
when the case runs it; the check counts commands, not flags.

A command word is never a string literal in the dispatch. It is a member of a
command table, so the check can see it. See
[the dispatch rule](#the-dispatch-rule).

## Where the command list comes from

The check does not keep its own list. It derives the commands from the tables
the CLI dispatches on:

| Table                                                          | Commands it contributes                                                                              |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `ENTRY_COMMANDS` (`apps/node/src/entry.ts`)                    | `setup`, `tokenizer`, `--version`, `service-run`, `seller start` and the `seller` and `buyer` groups |
| `CLI_COMMANDS`, `CONFIG_COMMANDS`                              | `logs`, `doctor`, `config validate`                                                                  |
| `SELLER_COMMANDS`                                              | `seller init`, `status`, `update`, `register`, `rpc`, `verify`, `name`, `service`, `promo`           |
| `RPC_COMMANDS`                                                 | `seller rpc set` and `seller rpc reset`; `seller rpc` alone is a command too                         |
| `SERVICE_COMMANDS`, `SELLER_PROMO_COMMANDS`, `VERIFY_COMMANDS` | the subcommands of `service`, `promo` and `verify`                                                   |
| `BUYER_COMMANDS` (`packages/buyer/src/constants.ts`)           | every `buyer` command                                                                                |
| `BUYER_CHANNELS_COMMANDS`                                      | `buyer channels close`                                                                               |

The function is `cliCommandPaths` in
[tooling/cli-e2e-coverage.ts](../tooling/cli-e2e-coverage.ts). A value added to
one of these tables becomes a command the check requires, so it cannot be
forgotten in the list. The tables are listed in `CLI_COMMAND_TABLES`.

Some constants are not command words. They are **argument tables**: flags and
argument values that the dispatch compares with arguments (`BUYER_INIT_FLAGS`,
`PAID_WITHDRAW_FLAGS`, `CHANNEL_WHEN_EXHAUSTED`, `SELLER_PROMO_LIMITS`,
`HELP_FLAGS`, `ARGUMENT_VALUES`). Each one is listed in `CLI_ARGUMENT_TABLES` in
the manifest with a reason. The check rejects an argument value that equals a
command word, so a command cannot hide behind an approved table.

## The dispatch rule

`pnpm cli-e2e:check` also parses `apps/node/src/*.ts` with the TypeScript
compiler. In a comparison (`===`, `!==`, `==`, `!=`), a `switch` case, or an
`includes`/`indexOf` call on a command-line value (`args`, `argv`, `rest`,
`positionals`, or a variable named `command`, `group`, `subcommand`, `action` or
`provider`), the other side must be one of:

- a member of an approved table, such as `SELLER_COMMANDS.INIT`;
- `undefined` or `null`;
- a template built only from approved members, such as
  `` `${ENTRY_COMMANDS.SELLER} ${SELLER_COMMANDS.REGISTER}` ``.

A string literal, a template with literal text, a string constant declared in
the same file, or a member of a table that is not approved is reported with its
line. Adding a table: list its name in `CLI_ARGV_COMMAND_TABLES` (command words)
or `CLI_ARGUMENT_TABLES` (arguments, with a reason). The check reports every use
of an unlisted table until it is listed.

## What the check verifies

For each derived command:

- it has exactly one entry: a covering test file or an exception;
- a covering test file is a `tests/lab/cli-e2e-*.test.ts` file, or a
  `tests/support/cli-e2e-*.ts` helper that a CLI end-to-end lab test imports and
  uses, and it exists;
- the file calls a function with an argument array that starts with the
  command's words, such as `buyer.run(['buyer', 'channels', 'close', prefix])`.
  A command inside `test.skip(...)` or `test.todo(...)` does not count, and a
  word mentioned in a constant does not count;
- an exception has a kind and a reason of at least 20 characters;
- an argument table has a reason of at least 20 characters and no value that is
  a command word.

It also rejects a manifest entry for a command the tables no longer list, and a
command listed twice. The check reads only regular files, not symlinks. It reads
the files; it does not run them. A call that passes the words shows that a test
runs the command, not that it asserts the right behavior: reviewers check that.

## Exception kinds

- `pending`: the command has no end-to-end test yet. The reason names the
  missing case. These entries are the follow-up list; the count should go down.
  A new `pending` entry needs a reason in the pull request.
- `out-of-harness`: the local harness cannot run the command by design, because
  it needs the network, an operating-system service manager or a release
  artifact. The reason says where the command is covered instead.

## Running it

```sh
pnpm cli-e2e:check
```

The output lists the command count, how many are covered, how many are pending
and how many are out of harness, then the pending commands, and the number of
dispatch source files it checked. The check is part of `pnpm lint`, so
`pnpm check` runs it.

The end-to-end cases themselves run in the lab suite:

```sh
node --import tsx --test tests/lab/cli-e2e-*.test.ts
```

They use the local harness only: a loopback chain, a fake engine and synthetic
wallets. They need no funded wallet, devnet or deployment.

## Where it runs in CI

- The `cli-coverage` job in
  [.github/workflows/ci.yml](../.github/workflows/ci.yml) runs
  `pnpm cli-e2e:check` on every pull request into `develop` or `main`, and on
  pushes to them. It has no path filter, and the `check` job requires it. Which
  branches require `check` is set by the branch rulesets.
- The `static` job runs `pnpm lint`, which includes the check, except for a pull
  request into `develop` that changes only `apps/docs`.
- The `lab` job runs `tests/lab/**/*.test.ts` in two shards. That glob includes
  every `tests/lab/cli-e2e-*.test.ts` file, so the end-to-end cases run in CI.

## Limits

- A command word that reaches the dispatch from another file, through an import
  or a concatenated string, is not followed. Bare identifiers are not resolved
  across files; a callback parameter that compares with an argument passes.
- Only `test.skip` and `test.todo` are recognized as skipped; an `if (false)`
  block is not.
- The root help flags `--help` and `-h` are argument values (`HELP_FLAGS`), not
  commands. `buyer` keeps its own list (`BUYER_HELP_FLAGS` in `packages/buyer`),
  which repeats `-h`.
- The usage text in `apps/node/src/cli.ts` is written by hand and is not checked
  against the tables.
- The manifest is reviewed in the pull request that changes it; the check does
  not know who approved an exception.
