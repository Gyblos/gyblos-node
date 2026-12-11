# CLI end-to-end coverage

Every `gyblos` command, seller and buyer, ships with an end-to-end test or a
reviewed exception. `pnpm cli-e2e:check` enforces this, and also that command
words reach the CLI only through their named tables. It runs in seconds, without
the end-to-end suites, locally and in the `cli-coverage` job of
[.github/workflows/ci.yml](../.github/workflows/ci.yml).

The check is a static guard. It reads the sources and the test files; it does
not run them. The lab suites run the commands. [Limits](#limits) lists what the
check cannot see.

## The rule

A new command, or a new subcommand, lands with one of two things:

- a case in a `tests/lab/cli-e2e-*.test.ts` file that runs the command through
  the CLI harness (`tests/support/cli-e2e-*.ts`), or
- an explicit exception in
  [tooling/cli-e2e-coverage-manifest.ts](../tooling/cli-e2e-coverage-manifest.ts)
  with a kind and a reason that says why no end-to-end test runs it.

A new flag that changes behavior is covered by the command's end-to-end case
when the case runs it; the check counts commands, not flags.

A command word written as a string literal in `apps/node/src` is reported. See
[the literal rule](#the-literal-rule).

## Where the command list comes from

The check does not keep its own list. It derives the commands from the tables
the CLI dispatches on:

| Table                                                                                                                                                                                          | Commands it contributes                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `ENTRY_COMMANDS` (`apps/node/src/entry.ts`)                                                                                                                                                    | `setup`, `tokenizer`, `--version`, `service-run`, `seller start` and the `seller` and `buyer` groups                     |
| `CLI_COMMANDS`, `CONFIG_COMMANDS`, `SELLER_COMMANDS`, `SERVICE_COMMANDS`, `SELLER_PROMO_COMMANDS`, `VERIFY_COMMANDS`, `RPC_COMMANDS`, `BUYER_CHANNELS_COMMANDS` (`apps/node/src/constants.ts`) | `logs`, `doctor`, `config validate`, the seller subcommands, `seller rpc` with `set` and `reset`, `buyer channels close` |
| `BUYER_COMMANDS` (`packages/buyer/src/constants.ts`)                                                                                                                                           | every `buyer` command                                                                                                    |

The function is `cliCommandPaths` in
[tooling/cli-e2e-coverage.ts](../tooling/cli-e2e-coverage.ts). The tables are
listed in `CLI_COMMAND_TABLES`, typed by key, so a value added to one of them
becomes a command the check requires.

## Argument values

Some constants are not command words but values a command takes: `ask`,
`continue` and `stop` for `buyer when-exhausted`, `off` for `buyer auto` and
`buyer code`, and the limits of `seller promo`. Each table is listed in
`CLI_ARGUMENT_TABLES` in the manifest with a reason. The check rejects an
argument value that equals a command word, so a command cannot hide behind an
approved table.

Flags such as `--yes`, `--help` or `--network` are options, not command words,
and the check does not cover them. See [Limits](#limits).

## The literal rule

In each top-level `.ts` file of `apps/node/src` (tests excluded), the check
reports a string literal whose text is a command word or an argument value when:

- it is an operand of `===`, `!==`, `==` or `!=`, a `case` clause, or the first
  argument of `includes`, `indexOf`, `lastIndexOf` or `has`, whatever the other
  side is. An alias, a cast or a callback parameter does not hide it; or
- it is held in a declaration: the initializer of a variable
  (`const WORD = 'status'`), a property or element of one
  (`{ SELLER: 'buyer' }`, `['seller', 'start']`), or the array given to a `new`
  expression such as `new Set([...])`.

A declaration is exempt only when it is an owner in `CLI_WORD_OWNERS`, in the
file that owns it: for example `SELLER_COMMANDS` in
`apps/node/src/constants.ts`. The same name in any other file is reported, and
each owner must be an exported constant of its file.

Occurrences that are not commands, such as the role name `seller` in `LOG_ROLES`
or the display state `off`, and copies that cannot be derived yet, are listed in
`CLI_LITERAL_SITES` with the path, the word, the exact count and a reason. A
count that drifts from the occurrences fails, and a site with no occurrence left
is stale and fails. Adding a word or occurrence needs a review.

## What the check verifies

For each derived command:

- it has exactly one entry: a covering test file or an exception;
- a covering file is a `tests/lab/cli-e2e-*.test.ts` file, or a
  `tests/support/cli-e2e-*.ts` helper that a CLI end-to-end lab test imports and
  uses; the file exists;
- the file has a call, not rooted at `console`, `assert` or `expect`, whose
  argument array starts with the command's words, such as
  `buyer.run(['buyer', 'channels', 'close', prefix])`. A call inside
  `test.skip(...)` or `test.todo(...)` does not count. Neither does a call
  inside a test whose options set `skip` or `todo` to anything other than
  `false` or `undefined`, such as `{ skip: NATIVE_CAPABILITY.transportSkip }`: a
  skipped case proves nothing. A call inside an `assert` still counts. A word
  mentioned in a constant does not count;
- an exception has a kind and a reason of at least 20 characters;
- an argument table has a reason of at least 20 characters and no command word;
- `apps/node/src` and the two test directories are real directories, not
  symbolic links, and symbolic-link files inside them are skipped.

It also rejects a manifest entry for a command the tables no longer list, and a
command listed twice.

## Exception kinds

- `pending`: the command has no end-to-end test yet, or its only case is skipped
  on some hosts. The reason names the missing case. These entries are the
  follow-up list; the count should go down. A new `pending` entry needs a reason
  in the pull request. Six commands are pending only because their one case is
  gated by `NATIVE_CAPABILITY.transportSkip`: `seller start`, `buyer start`,
  `buyer chat`, `buyer when-exhausted`, `buyer withdraw` and
  `buyer channels close`. They run where the native transport can bind on the
  host, and the check does not count them until the case runs ungated.
- `out-of-harness`: the local harness cannot run the command by design, because
  it needs the network, an operating-system service manager or a release
  artifact. The reason says where the command is covered instead.

## Running it

```sh
pnpm cli-e2e:check
```

The output lists the command count, how many are covered, how many are pending
and how many are out of harness, then the pending commands, and the number of
source files the literal rule checked. The check is part of `pnpm lint`, so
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

- The check reads words, not behavior. A dead call still counts: a call under
  `if (false)`, a helper that is never invoked, or code after a `return`. The
  lab run is the proof that a case runs.
- A word held outside `apps/node/src`, in `packages/`, is not followed, and
  neither is a word reached through an identifier defined elsewhere.
- Dispatch by identifier keys (`{ status: handler }[name]`), by a computed or
  concatenated string, or by a template with substitutions is not followed. A
  function that returns a word, or a word in a function's return object, is not
  followed either.
- An options object built by a spread (`{ ...options }`) is not inspected, so a
  `skip` inside one is not seen.
- Subdirectories of `apps/node/src` are not scanned. There are none today.
- Flags are not checked. The root CLI compares `--help` and `-h` as literals in
  `apps/node/src/cli.ts` and `cli-rpc.ts`, which repeats `BUYER_INIT_FLAGS.HELP`
  and `BUYER_HELP_FLAGS` in `packages/buyer`. That duplicate predates the check.
  The root CLI cannot import `packages/buyer` (only the buyer executables may),
  so removing it needs a shared home for the help flags. It is a follow-up.
- `CLI_LITERAL_SITES` and `CLI_WORD_OWNERS` are reviewed in the pull request
  that changes them; the check does not know who approved them.
- The usage text in `apps/node/src/cli.ts` is written by hand and is not checked
  against the tables.
