# CLI end-to-end coverage

Every `gyblos` command, seller and buyer, ships with an end-to-end test or a
reviewed exception. `pnpm cli-e2e:check` enforces this in seconds, without
running the end-to-end suites.

## The rule

A new command, or a new subcommand, lands with one of two things:

- a case in a `tests/lab/cli-e2e-*.test.ts` file that runs the command through
  the CLI harness (`tests/support/cli-e2e-*.ts`), or
- an explicit exception in
  [tooling/cli-e2e-coverage-manifest.ts](../tooling/cli-e2e-coverage-manifest.ts)
  with a kind and a reason that says why no end-to-end test runs it.

A new flag that changes behavior is covered by the command's end-to-end case
when the case runs it; the check counts commands, not flags.

## Where the command list comes from

The check does not keep its own list. It derives the commands from the tables
the CLI dispatches on:

| Table                                                          | Commands it contributes                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `ENTRY_COMMANDS` (`apps/node/src/entry.ts`)                    | `setup`, `tokenizer`, `--version`, `service-run` and the `seller` and `buyer` groups       |
| `CLI_COMMANDS`, `CONFIG_COMMANDS`                              | `logs`, `doctor`, `config validate`                                                        |
| `SELLER_COMMANDS`                                              | `seller init`, `status`, `update`, `register`, `rpc`, `verify`, `name`, `service`, `promo` |
| `SERVICE_COMMANDS`, `SELLER_PROMO_COMMANDS`, `VERIFY_COMMANDS` | the subcommands of `service`, `promo` and `verify`                                         |
| `BUYER_COMMANDS` (`packages/buyer/src/constants.ts`)           | every `buyer` command                                                                      |
| `BUYER_CHANNELS_COMMANDS`                                      | `buyer channels close`                                                                     |

The function is `cliCommandPaths` in
[tooling/cli-e2e-coverage.ts](../tooling/cli-e2e-coverage.ts). A value added to
one of these tables becomes a command the check requires, so it cannot be
forgotten in the list.

The dispatch in `apps/node/src/cli.ts` and `apps/node/src/entry.ts` compares
against these table values. A command word typed as a literal in the dispatch,
without a table entry, is not seen by the check: add the word to its table
first.

## What the check verifies

For each derived command:

- it has exactly one entry: a covering test file or an exception;
- a covering test file is a `tests/lab/cli-e2e-*.test.ts` file, or a
  `tests/support/cli-e2e-*.ts` helper that some CLI end-to-end lab test imports,
  and it exists;
- the file runs every word of the command as a quoted literal, such as
  `'buyer', 'channels', 'close'`;
- an exception has a kind and a reason of at least 20 characters.

It also rejects a manifest entry for a command the tables no longer list, and a
command listed twice. The check reads the files; it does not run them. The word
match shows that a test mentions the command, not that the test asserts its
behavior: reviewers check that part.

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
and how many are out of harness, then the pending commands. The check is part of
`pnpm lint`, so `pnpm check` runs it.

The end-to-end cases themselves run in the lab suite:

```sh
node --import tsx --test tests/lab/cli-e2e-*.test.ts
```

They use the local harness only: a loopback chain, a fake engine and synthetic
wallets. They need no funded wallet, devnet or deployment.

## Where it runs in CI

- The `static` job in [.github/workflows/ci.yml](../.github/workflows/ci.yml)
  runs `pnpm lint` on every pull request into `develop` or `main`, except a pull
  request into `develop` that changes only `apps/docs`. So it runs
  `pnpm cli-e2e:check` there.
- The `lab` job in the same workflow runs `tests/lab/**/*.test.ts` in two
  shards. That glob includes every `tests/lab/cli-e2e-*.test.ts` file, so the
  end-to-end cases run in CI.

## Limits

- The check counts commands from the tables, so a new command word added only to
  the dispatch is missed until it is added to a table.
- A word match is evidence of a mention, not of an assertion.
- The manifest is reviewed in the pull request that changes it; the check does
  not know who approved an exception.
