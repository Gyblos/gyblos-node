# CLI end-to-end coverage

Every `gyblos` command, seller and buyer, has an end-to-end test or a reviewed
exception. `pnpm cli-e2e:check` enforces this, and also that command words reach
the CLI through their named tables. It runs in seconds, without the end-to-end
suites, locally and in the `cli-coverage` job of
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

A new flag is not a command, and the check does not require coverage of it. The
flag is still covered by the command's end-to-end case when the case passes it.

Dispatch by command word is checked too. A word is reported when the code
compares, looks up or holds it outside the table that owns it. See
[the literal rule](#the-literal-rule).

## Where the command list comes from

The check does not keep its own list. It derives the commands from the tables
the CLI dispatches on:

| Table                                                                                                                                                                                          | Commands it contributes                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ENTRY_COMMANDS` (`apps/node/src/entry.ts`)                                                                                                                                                    | `setup`, `tokenizer`, `--version`, `service-run`, `seller start` and the `seller` and `buyer` groups, whose subcommands come from the tables below |
| `CLI_COMMANDS`, `CONFIG_COMMANDS`, `SELLER_COMMANDS`, `SERVICE_COMMANDS`, `SELLER_PROMO_COMMANDS`, `VERIFY_COMMANDS`, `RPC_COMMANDS`, `BUYER_CHANNELS_COMMANDS` (`apps/node/src/constants.ts`) | `logs`, `doctor`, `config validate`, the seller subcommands, `seller rpc` with `set` and `reset`, `buyer channels` and `buyer channels close`      |
| `BUYER_COMMANDS` (`packages/buyer/src/constants.ts`)                                                                                                                                           | every `buyer` command, `buyer start` included                                                                                                      |

The function is `cliCommandPaths` in
[tooling/cli-e2e-coverage.ts](../tooling/cli-e2e-coverage.ts). The tables are
listed in `CLI_COMMAND_TABLES`, typed by key, so a value added to one of them
becomes a command the check requires. A table the CLI dispatches on that is not
listed there is invisible to the check (see [Limits](#limits)). A group that is
also a command, such as `buyer channels`, is covered only by a call whose next
argument is not one of its subcommands.

## Argument values

Some constants are not command words but values a command takes: `ask`,
`continue` and `stop` for `buyer when-exhausted`, `off` for `buyer auto` and
`buyer code`, and the limits and `--json` of `seller promo`. Each table is
listed in `CLI_ARGUMENT_TABLES` in the manifest with a reason. The check rejects
an argument table value that equals a command word, at any depth of the table. A
value that is not a command word is not dispatched as a command by the check; an
argument table is reviewed with the pull request that changes it.

## The literal rule

The check reads every regular `.ts` file directly in `apps/node/src`, except
`*.test.ts`. A file that does not parse fails the check; it is not skipped. It
reports a string literal in these cases:

- **Command word, anywhere.** A command word or argument value is an operand of
  `===`, `!==`, `==` or `!=`, a `case` clause, the key of an element access such
  as `table['status']`, the left side of `in`, or the first argument of
  `includes`, `indexOf`, `lastIndexOf`, `has`, `get`, `set`, `add`, `delete` or
  `hasOwnProperty`. It is also the second argument of `Object.hasOwn`, or of
  `Reflect.get`, `Reflect.has`, `Reflect.set` or `Reflect.deleteProperty`. It is
  also held outside its owner: the initializer of a variable, a parameter, a
  destructuring or parameter default, the right side of an assignment (an
  identifier, a property or an element of one of them), a branch of `?:`, `||`,
  `&&` or `??`, a property or element of one of these, the array given to `new`,
  or an inline set or array used directly for a lookup. It is also reported when
  it is listed inline and iterated with `for...of`, or used as the receiver of a
  method that is not a lookup, and when it is any word of an argument array
  passed to a call, such as `run('gyblos', ['--quiet', 'seller'])`.
- **Matched against an argument.** Any string literal, word or not, that is
  compared with, looked up in or matched against a command-line argument. An
  argument is a value rooted at `args`, `argv`, `rest` or `positionals`, or at a
  property with one of these names (such as `process.argv` or `cfg.args`). It
  reaches an argument through element access, a conditional, `??`, `||` or `&&`,
  a spread into an array literal, or a call of `slice`, `at`, `shift`, `pop`,
  `filter`, `map`, `trim`, `toLowerCase` or `toUpperCase`. An identifier
  initialized or destructured from one of these, a `for...of` loop variable over
  one, and a callback parameter of a call on one are arguments too. This is
  checked to a fixed point within the file. Matching methods are `includes`,
  `indexOf`, `lastIndexOf`, `has`, `startsWith` and `endsWith`; the literal they
  match is a lookup, and so is a string literal that is the receiver of one of
  them. A list initialized in the same file as an array literal or
  `new Set([...])` under any declaration of its name, and then looked up with an
  argument (`KNOWN.includes(args[0])`), is followed.
- **Unparseable file.** A file that does not parse fails the check.

Each hit carries a holder that names how the literal is used: `comparison`,
`lookup` or `argument` for an occurrence of those kinds, `an inline lookup` and
`an inline list` for an inline list, or the name of the declaration that holds
it: `LOG_ROLES`, `SERVICE`, `routes[]` for an element of `routes`,
`state.routes[]` for an element of a property, or the key of the object-literal
property that holds it, such as `cmd` in `{ cmd: 'seller' }`.

An owner declaration is exempt only when it is a top-level `export const` of its
own file, listed in `CLI_WORD_OWNERS`: for example `SELLER_COMMANDS` in
`apps/node/src/constants.ts`. A nested constant with the same name is reported,
and so is an owner declared with `let`.

Other occurrences are listed in `CLI_LITERAL_SITES`
([tooling/cli-literal-sites.ts](../tooling/cli-literal-sites.ts)) with the path,
the value, the holder, an exact count and a reason of at least 20 characters.
The holder must equal the holder the check reports, so a site binds that kind of
occurrence only: a comparison cannot reuse the count of a display label. A count
that drifts from the occurrences fails. A site with no occurrence left is stale
and fails. A duplicate site fails.

## What the check verifies

For each derived command:

- it has exactly one entry: a covering test file or an exception;
- a covering file is a `tests/lab/cli-e2e-*.test.ts` file, or a
  `tests/support/cli-e2e-*.ts` helper that a CLI end-to-end lab test imports and
  calls; the file exists;
- the file has a call, not rooted at `console`, `assert` or `expect`, whose
  argument array starts with the command's words, such as
  `buyer.run(['buyer', 'channels', 'close', prefix])`. A call that continues
  with a subcommand of the command does not count for the command: a call with
  `buyer channels close` does not cover `buyer channels`, but
  `['buyer', 'channels', '--json']` does. When the word after the command's
  words is not a literal, the call counts only for a command that has no
  subcommands. An argument array held in a variable of the same file counts as
  the array it holds;
- a call is skipped, and does not count, when it is `test.skip(...)` or
  `test.todo(...)`, a call of an identifier named `skip` or `todo`, a call
  through a string or template key (`test['skip']`), a comma expression, or an
  alias or destructuring of one of these (`const it = test.skip`,
  `const { skip } = test`); when an object-literal argument sets `skip` or
  `todo` to anything other than `false` or `undefined`; when it is a `test` call
  whose options cannot be read (an imported or spread object, a computed key, or
  options declared more than once in the file); or when it is a `test` call and
  `test` is not imported from `node:test` and declared once in the file. Options
  are read only from an inline object or a top-level `const` of the same file. A
  call rooted at `console`, `assert` or `expect` does not count, but a call
  nested in its arguments does;
- a `pending` or out-of-harness command with an ungated case in a
  `tests/lab/cli-e2e-*.test.ts` file fails: the case runs the command, so the
  command moves to `tests` and its exception is removed;
- an exception has a kind and a reason of at least 20 characters;
- an argument table has a reason of at least 20 characters and no command word;
- `apps/node/src` and the two test directories are real directories, and every
  entry in them that the check reads is a regular file. A symbolic link or a
  subdirectory in `apps/node/src` fails, and so does a file with a code
  extension other than `.ts`.

It also rejects a manifest entry for a command the tables no longer list, and a
command listed twice.

## Exception kinds

- `pending`: the command has no end-to-end test yet, or its only case is gated.
  The reason names the missing case. These entries are the follow-up list; the
  count should go down. A new `pending` entry needs a reason in the pull
  request. Eight commands are pending only because their cases are skipped
  unless the native transport can bind on the host
  (`NATIVE_CAPABILITY.transportSkip`): `setup`, `buyer init`, `seller start`,
  `buyer start`, `buyer chat`, `buyer when-exhausted`, `buyer withdraw` and
  `buyer channels close`. The check does not count a gated case as coverage,
  because a skipped case proves nothing. The pool-migration cases also need
  `CLI_E2E_LEGACY_ROOT`.
- `out-of-harness`: the local harness cannot run the command by design, because
  it needs the network, an operating-system service manager or a release
  artifact, or because it is a process entry point rather than a user command
  (such as `service-run` or `--version`). The reason says where the command is
  covered instead.

## Running it

```sh
pnpm cli-e2e:check
```

The output lists the command count, how many are covered by an ungated case, how
many are pending and how many are out of harness, then the pending commands. It
also counts the source files the literal rule read and the reviewed sites and
owner tables it checked. The check is part of `pnpm lint`, so `pnpm check` runs
it.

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
  every `tests/lab/cli-e2e-*.test.ts` file. A case that the native gate skips
  does not run there.

## Limits

- The check reads words, not behavior. A dead call still counts: a call under
  `if (false)`, a helper that is never invoked, or code after a `return`. A call
  that only parses argv, such as `parseCommand(['seller', 'start'])`, counts as
  running the command. The lab run is the proof that a case runs.
- A helper counts when a CLI end-to-end lab test imports and calls it, even when
  every test that calls it is gated. A command that only such a helper runs must
  be listed as pending by hand, as `setup` and `buyer init` are.
- Argument values that reach a comparison through another route are not
  followed: through a function parameter
  (`function pick(value) { return value === 'promote' }`), a property of an
  object other than `argv`, a closure over another variable, or a list imported
  from another file. Dispatch of a new command must go through a command table.
- Dispatch by identifier keys (`{ status: handler }[name]`), by a computed or
  concatenated string, or by a template with substitutions is not followed. A
  word returned from a function is not followed either, and neither is an
  argument looked up in a map built elsewhere.
- A command table the CLI dispatches on must be listed in `CLI_COMMAND_TABLES`;
  the check cannot see a table that is not listed there.
- A word held in `packages/`, or in a `*.test.ts` file of `apps/node/src`, is
  not followed.
- Test options are followed only in the forms described above. A mutation of an
  options constant (`options.skip = true`), a test name declared twice in the
  same file (shadowing), a `t.skip()` called inside a test body, and an alias of
  `test` other than the forms above are not followed.
- Argument tables are reviewed, not checked for dispatch: a value that is not a
  command word but is dispatched through an identifier is not required to have a
  test. A reviewer checks each argument table entry in the pull request.
- Exception reasons are not verified against the files. The pending ratchet
  catches only an ungated covering case; it does not check that the case named
  in a reason exists.
- Flags are not command words, and the check does not derive them. `--help` and
  `-h` are in no table; they are compared or held as literals in
  `apps/node/src/cli.ts` and `apps/node/src/cli-rpc.ts`, and reviewed there. The
  root CLI cannot import the buyer help flags from `packages/buyer` (only the
  buyer executables may), so this duplicate predates the check. Removing it
  needs a shared home for the help flags; that is a follow-up.
- `runsCommand` counts any call in a covering file whose argument array starts
  with the command's words, not only calls that run the CLI. A reviewer checks
  that the call runs the CLI.
- The owner names in the manifest are checked to be top-level exported constants
  of their files; that they are the same objects the command tables import is by
  convention, not checked at runtime.
- `CLI_LITERAL_SITES`, `CLI_WORD_OWNERS` and the exceptions are reviewed in the
  pull request that changes them; the check does not know who approved them.
- A case's options that come from another file (for example a shared
  `NATIVE_TEST_OPTIONS`) are not read by the pending ratchet, so a case that
  became ungated through such an object is not flagged; the pending entry is
  then moved by hand. For coverage, options that cannot be read count as
  skipped.
- The pending ratchet does not follow support helpers: an ungated lab case that
  calls a helper which runs a pending command is not flagged.
- A word passed as a plain call argument is not reported, such as
  `register('seller', run)` or `commands.push({ name: 'seller' })`. Neither is a
  word key of an object literal indexed by an argument
  (`{ seller: run }[args[0]]`), a regular expression tested against an argument
  (`/^seller$/.test(args[0])`), or a method looked up by element access
  (`args['includes']('seller')`).
- A call in a test body counts even when a condition before it returns early
  (`if (gate) return;`).
- Chat slash commands (`CHAT_COMMANDS` in `packages/buyer`, such as `/settle`)
  run inside `buyer chat`, which is pending; they are not derived as commands.
- A reviewed site records a count per file, value and holder, not a line, so
  moving an occurrence within the file keeps the site valid.
- Argument names are tracked per file, not per scope: a name reused in another
  function can be read as an argument. Such a false positive is resolved with a
  reviewed site.
- The usage text in `apps/node/src/cli.ts` is written by hand and is not checked
  against the tables.
