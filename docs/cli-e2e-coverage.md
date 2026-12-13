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
  the CLI harness (`tests/support/cli-e2e-*.ts`), inside a `test` that runs (see
  [What the check verifies](#what-the-check-verifies)), and the file listed
  under `tests` for the command in
  [tooling/cli-e2e-coverage-manifest.ts](../tooling/cli-e2e-coverage-manifest.ts),
  or
- an explicit exception in the same manifest with a kind and a reason that says
  why no end-to-end test runs it.

A case file is not enough on its own: the manifest must name it, so the check
can tell which file is meant to cover the command. When a case reaches the
command through a support helper (`tests/support/cli-e2e-*.ts`), list the helper
instead, and a running case in a lab file must call it.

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
listed there is invisible to the check (see [Limits](#limits)). A top-level
`*_COMMANDS` constant in `apps/node/src` that the tables do not list fails the
check, unless the manifest exempts it with a reason; `UPDATE_COMMANDS` is
exempt, since it maps each role to display text rather than dispatching on it. A
group that is also a command, such as `buyer channels`, is covered only by a
call whose next argument is not one of its subcommands.

`ENTRY_COMMANDS` stays in `apps/node/src/entry.ts` for now. Moving it to a
shared module is a structural change that belongs in its own pull request. The
copies of its words that the code still spells out are reviewed sites in
`CLI_LITERAL_SITES`. Five product files use the table constant, not a literal
word, for the same value (`apps/node/src/cli.ts`, `constants.ts`,
`buyer-auto-cli.ts`, `buyer-code-cli.ts` and `cli-verify-github.ts`); the
literal rule requires that, and no value changed.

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
  `hasOwnProperty`. It is also the second argument of a `hasOwn` method call (in
  practice `Object.hasOwn`; the method name is matched on any receiver), or of
  `Reflect.get`, `Reflect.has`, `Reflect.set` or `Reflect.deleteProperty`. It is
  also held outside its owner: the initializer of a variable, a parameter, a
  destructuring or parameter default, the right side of a plain `=` assignment
  (an identifier, a property or an element of one of them), a branch of `?:`,
  `||`, `&&` or `??`, a property or element of one of these, the array given to
  `new`, or an inline set or array used directly for a lookup. It is also
  reported when it is listed inline and iterated with `for...of`, or used as the
  receiver of a method that is not a lookup, and when it is any word of an
  argument array passed to a call or a `new` expression, or spread into its
  arguments, such as `run('gyblos', ['--quiet', 'seller'])` and
  `run(...['seller'])`. An argument array is an array literal, a spread of one,
  or one reached through a type assertion, `satisfies`, parentheses, a
  conditional or logical branch (`run('gyblos', flag ? ['seller'] : [])`,
  `run('gyblos', ([] as string[]) || ['seller'])`), `Array(...)`,
  `new Array(...)`, `Array.of(...)`, `Array.from(...)`, or the first argument of
  a `new` such as `new Set([...])`. A word in a branch of an element of such an
  array (`run('gyblos', [flag ? 'seller' : 'start'])`) counts. So does an array
  given as a property of an object passed directly to a call or a `new`, or of
  an object reached through a branch, a spread or another object, and an object
  inside an argument array (`run({ command: 'gyblos', args: ['seller'] })`,
  `run({ ...(mainnet ? { args: ['seller'] } : {}) })`,
  `run({ opts: { args: ['seller'] } })`, `run({ argv: ['seller'] })`).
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
  them. A list initialized in the same file as an array literal, a spread of one
  (`[...new Set([...])]`), `new Set([...])` or `Array.from(...)` of one, under
  any declaration of its name, and then looked up with an argument
  (`KNOWN.includes(args[0])`), is followed. A same-file constant that holds a
  literal counts too: `const MIGRATE = 'migrate'` compared with an argument
  (`command === MIGRATE`) or used in a `case` of a switch on one is reported. A
  property of a same-file object literal read by name or string key counts the
  same way (`command === ROUTES.run`, `ROUTES['run']`). A reference to a member
  of a table the file itself owns is not reported when an argument is matched
  against it in that file (`case ENTRY_COMMANDS.SELLER:` in `entry.ts`), because
  that is the dispatch the table exists for. A string literal with the same
  value in that file is still reported.
- **Unparseable file.** A file that does not parse fails the check.

Each hit carries a holder that names how the literal is used: `comparison`,
`lookup` or `argument` for an occurrence of those kinds, `an inline lookup` and
`an inline list` for an inline list, or the name of the declaration that holds
it: `LOG_ROLES` for `const LOG_ROLES = [...]`, `SERVICE` for a literal inside
`const SERVICE = { ... }`, `routes[]` for a literal assigned to an element
(`routes['x'] = 'seller'`), `state.routes[]` for an element of a property, or
the key of an object-literal property that is destructured at once, such as
`cmd` in `const { cmd } = { cmd: 'seller' }`.

An owner declaration is exempt only when it is a top-level `export const` of its
own file, listed in `CLI_WORD_OWNERS`: for example `SELLER_COMMANDS` in
`apps/node/src/constants.ts`. A nested constant with the same name is reported,
and so is an owner declared with `let`. Only a name declared once at the top
level is exempt. A name declared twice or more at the top level is reported at
every declaration, and a nested declaration of an exempt name is reported too.
The exemption covers references to the owner's members (such as
`SELLER_COMMANDS.INIT`) when an argument is matched against them in the owner's
file, and a string literal with the same value is still reported. A string key
of an element access (`table['run']`) is still reported, since a key is a
lookup. In an owner's initializer, the owner's words are its data and are not
reported when they are an array passed directly to `new`, `Array.of(...)`,
`Array(...)` or `Array.from(...)`
(`export const SELLER_COMMANDS = new Cmd(['seller'])`), or an array that is only
a value of an object literal in it (`{ RUN: ['seller'] }`). An array passed to a
call is reported, including one inside an object literal of the initializer
(`{ RUN: run('gyblos', ['seller']) }`). So are an object passed to `new`, and an
array from `Array.of(...)` passed to `new` (`new Cmd(Array.of('seller'))`).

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
  `tests/support/cli-e2e-*.ts` helper that a CLI end-to-end lab test calls
  inside a running `test`; the file exists;
- in a case file, the call sits inside a `test` that runs. A `test` is a call of
  `test` imported from `node:test` and declared once in the file, a call of
  `test` on a namespace import of `node:test` (`nt.test(...)`), or a call of a
  property named `test` inside a running test (a subtest such as `t.test(...)`).
  A `describe` or `suite` counts as a suite only when it is imported from
  `node:test`, under its own name or under an import alias
  (`import { describe as d }`), or called on its namespace import; a
  `describe.only(...)`, a const alias of `describe` (`const d = describe`), or a
  suite reached through another object does not, so its tests fail closed. A
  call at the top level of a case file, in a plain function, in a `describe` or
  `suite` body outside a test, or inside a call that is neither a test nor a
  recognized suite does not count. In a case file, a function written in a test
  body or in a suite counts only when it is the one function argument of a
  `test` or `suite` call, and that argument is the last one. Any other function
  does not count, even when it is called later: a function declared or held in a
  variable, a method, a constructor, an accessor, a class static block, a second
  function argument, a function passed to another call, or an immediately
  invoked function. So the `test(...)` call belongs in the case file itself. A
  helper file is read as a whole: its calls count once a running case calls the
  helper;
- the call is not rooted at `console`, `assert` or `expect`, and its argument
  array starts with the command's words, such as
  `buyer.run(['buyer', 'channels', 'close', prefix])`. A call that continues
  with a subcommand of the command does not count for the command: a call with
  `buyer channels close` does not cover `buyer channels`, but
  `['buyer', 'channels', '--json']` does. When the word after the command's
  words is not a literal, the call counts only for a command that has no
  subcommands. An argument array held in a variable counts as the array it holds
  only when the variable is a `const` declared once in the file; a `let` or
  `var` variable and a variable declared twice do not count;
- a call is skipped, and does not count, when it is a call of a property named
  `skip` or `todo` (`test.skip(...)`, `t.todo(...)`), a call of an identifier
  named `skip` or `todo`, a call through a string or template key
  (`test['skip']`), or a comma expression whose last operand is a skip
  (`(0, test.skip)(...)`). A call through a name that may hold a skip is skipped
  too, and so is the function it receives. Such a name is one that the file
  declares with `let` or `var`, assigns anywhere, takes as a parameter or a loop
  variable, or declares with a `const` whose value contains a skip, a test, a
  namespace of `node:test`, a call outside a function, or a name that is already
  skip-bound (a name used inside a function body counts too). That includes an
  alias or destructuring of a skip (`const it = test.skip`,
  `const { skip } = test`), a `.bind` of one
  (`const it = test.skip.bind(test)`), and a chain of these. A `const` that is a
  plain alias of `test` (`const t = test`) counts as `test` when its name is
  declared once in the file; a name declared more than once is read as skipped.
  Any other call with an object literal argument that sets `skip` or `todo` is
  skipped too. When an argument of a `test`, `describe` or `suite` call other
  than its title or a function written in the call sets `skip` or `todo` to
  anything other than `false` or `undefined`, in either position, so both
  `test('x', { skip: true }, fn)` and `test({ name: 'x', skip: true }, fn)` are
  skipped; when that argument is an identifier that the file does not declare as
  an object, so a title held in a variable (`test(TITLE, fn)`) is read as
  skipped, which fails closed; when the options of such a call cannot be read
  (an imported or spread object, a computed key, or options declared more than
  once in the file); or when it is a `test` call and `test` is not imported from
  `node:test` and declared once in the file. Options are read only from an
  inline object or a top-level `const` of the same file. A call rooted at
  `console`, `assert` or `expect` does not count, but a call nested in its
  arguments does;
- a `pending` or out-of-harness command with an ungated case in a
  `tests/lab/cli-e2e-*.test.ts` file fails: the case runs the command, so the
  command moves to `tests` and its exception is removed;
- an exception has a kind and a reason of at least 20 characters;
- an argument table has a reason of at least 20 characters and no command word;
- a command-table exemption has a reason of at least 20 characters;
- `apps/node/src` and the two test directories are real directories, and every
  entry in them that the check reads is a regular file. A symbolic link or a
  subdirectory in `apps/node/src` fails, and so does a file with a code
  extension other than `.ts`. The owner files named in the manifest are read the
  same way: a path that leaves the repository, or a symbolic link, fails.

It also rejects a manifest entry for a command the tables no longer list, a
command listed twice, and a `*_COMMANDS` variable, parameter, enum, namespace,
class or function in `apps/node/src` (at any depth, including destructured
variables) that is neither a listed command table nor an exemption with a
reason.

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

Today the output reports 0 covered commands. Every case in
`tests/lab/cli-e2e-*.test.ts` is skipped by the native transport gate or by a
skip constant, so none counts, and the manifest lists no covering file yet. The
28 pending and 9 out-of-harness entries are the follow-up list; the covered
count should rise as those cases become ungated or get a covering file.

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

The check guards against accidental drift in CI, not against deliberate evasion.
The limits below are accepted as documented. Closing the import and name forms
needs type-aware detection with the TypeScript type checker; the check is
syntactic.

- The check reads words, not behavior. A dead call still counts: a call under
  `if (false)` or behind `false && ...`, a helper in a support file that is
  never invoked, a method of a support-file class that is never instantiated, or
  code after a `return`. A call that only parses argv, such as
  `parseCommand(['seller', 'start'])`, counts as running the command. The lab
  run is the proof that a case runs.
- A reviewed site is keyed by path, value, holder and count, not by line. A
  change to a reviewed occurrence that keeps its holder and count can pass the
  check, for example replacing `if ('code' in discovery)` with a line that
  dispatches on `'code'`. The diff reviewer must see that change. This limit is
  accepted: the check guards against accidental drift, not a deliberate rewrite.
  Binding a site to its line text would close the gap; the check does not do
  that.
- A helper is followed one level. A case must call it inside a running `test`,
  and the helper's own calls then count. A helper that calls another helper is
  not followed, so the calls in the second helper do not count. A helper that
  the case file declares itself
  (`async function open() { return cliE2eHost(); }`) is not followed either.
  Every argument-array call in the lab case files that starts with a command
  word sits directly in a test body today, so none is missed for this reason.
- A support helper that a running case calls credits every command it runs, not
  only the calls the case makes, including those in functions it never calls.
  One ungated caller therefore covers all of them. A helper is matched by a
  relative import that resolves, from the case file, to the helper's path, with
  or without its `.ts` extension. A package import, a sibling file with the same
  name, or an imported name that the case file declares again (`const run = ...`
  in the test) is not the helper.
- Test forms that are not credited, and so fail closed: `test.only(...)`,
  `describe.only(...)`, a const alias of `describe` or `suite`, a suite reached
  through another object, a `let` or `var` alias of `test`, a callback held in a
  variable (`test('x', body)`), a namespace-imported helper
  (`host.cliE2eHost()`), an alias of a helper, `test.describe(...)` on the
  default import of `node:test`, and `describe` hooks such as `before` and
  `after`. A case that uses one of them is not counted.
- Argument values that reach a comparison through another route are not
  followed: through a function parameter
  (`function pick(value) { return value === 'promote' }`), a parameter default
  (`function main(args, command = args[0])`), a callback parameter after the
  first (`args.reduce((seen, arg) => ...)` does not track `arg`), a template
  literal of an argument (`` `${args[0]}` === 'promote' ``), a property of an
  object other than `argv`, a closure over another variable, or a list imported
  from another file.
- The elements of a `const` argument array can still be written
  (`argv[1] = 'other'`); such a write is not followed, so the array is read as
  it was declared.
- Properties of a same-file object are followed only by name or string key
  (`ROUTES.run`, `ROUTES['run']`). A destructured property
  (`const { run } = ROUTES`), an array index (`ROUTES[0]`), a computed key, a
  `Map` built from literals and looked up with an argument
  (`new Map([['seller', 1]]).get(cmd)`), and an object from another file,
  including an `export default` object, are not followed. Compound assignments
  (`||=`, `??=`) and TypeScript enum members are not followed either. Dispatch
  of a new command must go through a command table. The derivations listed in
  the literal rule are the whole set: a value reached through `find`,
  `String(...)`, `Object.values(...)` or a `Map` built from argv is not
  followed.
- A word held in a class field (`words = ['seller']`) or returned from a
  function (`return ['seller']`), and a list read through `this`
  (`this.known.includes(args[0])`), are not followed.
- These forms are not followed: a comma expression
  (`run('gyblos', (0, ['seller']))`), a comparison with a conditional
  (`args[0] === (flag ? 'seller' : 'start')`), an object returned from a
  function whose array is passed on later, such as the spawn specs that
  `apps/node/src/cli-self-update.ts` returns
  (`return { command, args: [...] }`), a method or getter of an object argument
  (`{ args() { return ['seller']; } }`), an object inside an array that is a
  property value (`run({ args: [{ x: ['seller'] }] })`), and a property read
  from an inline object (`run({ args: ['seller'] }.args)`).
- A list copied from another list in the same file (`const K = [...A]`,
  `Array.from(A)`, or a spread of an identifier) is not followed. A command word
  held in `A` is still reported where it is held; only an argument value that is
  not a command word, matched through the copy, is not reported.
- Dispatch by identifier keys (`{ status: handler }[name]`), by a computed or
  concatenated string, or by a template with substitutions is not followed. A
  word returned from a function is not followed either, and neither is an
  argument looked up in a map built elsewhere.
- A command table with a name that does not end in `_COMMANDS` is not seen, and
  neither is one outside `apps/node/src`, such as `CHAT_COMMANDS` in
  `packages/buyer`. A `*_COMMANDS` name is checked on every variable, parameter,
  enum, namespace, class, class property, function declaration and function
  expression, and on every import binding from a relative module, in
  `apps/node/src`, including destructured and function-local variables. A name
  made at runtime is not seen. The check goes on the name alone.
- A command table with no `*_COMMANDS` name is not seen: an object literal in a
  parameter's default value, an object key, an enum member or a class static
  property. A name is checked wherever it is bound in `apps/node/src`, including
  parameters, class, function and function expression bindings, and import
  bindings from a relative module. The import limits are in the next bullets.
- An import is read by its local name, and only from a relative module. A table
  imported under a local name that does not end in `_COMMANDS` is not checked
  (`import { HIDDEN_COMMANDS as T } from './table'`), and a table reached
  through a namespace import (`NS.HIDDEN_COMMANDS.HIDDEN`) is not read.
- An owner's own `*_COMMANDS` name is accepted when any relative module imports
  it, not only the owner (`import { SELLER_COMMANDS } from './other'`), because
  the check goes on the name.
- A specifier that does not start with `.` is not checked. An absolute path or a
  `file:` URL to a table in this repository is accepted as a limit. A package is
  out of scope, because its table is outside `apps/node/src`.
- A re-export (`export { HIDDEN_COMMANDS } from './table'`) is not read. A
  string with spaces that holds several command words (`'seller register'`) is
  compared as one value and is not reported. Compose such a value from the table
  members (`${ENTRY_COMMANDS.SELLER} ${SELLER_COMMANDS.REGISTER}`), as `cli.ts`
  does.
- The table list (`CLI_COMMAND_TABLES`) and its derivation (`cliCommandPaths`)
  are kept by hand. A test gives each table a marker word and fails when a table
  stops contributing paths, but a new table still needs its derivation written.
- A word held in `packages/`, or in a `*.test.ts` file of `apps/node/src`, is
  not followed.
- Test options are followed only in the forms described above. A mutation of an
  options constant (`options.skip = true`) and a `t.skip()` called inside a test
  body are not followed. A test name declared twice in the same file (shadowing)
  is not followed either, so its calls are not credited. A `const` alias of
  `test` (`const it = test`) counts as `test` when its name is declared once; a
  name declared more than once, a name bound with `let` or `var`, or one derived
  from a skip, is read as skipped, so its calls are not credited.
- A call `x.test(...)` counts as a test call whatever `x` is, so
  `const r = { test: test.skip }; r.test('seller start', ...)` is credited. No
  case in the repository calls `.test(` on such an object; a case that does
  needs its own review.
- Names are read for the whole file, not per block or function: a name declared
  inside one function is the same name wherever else the file calls it. A
  parameter named `test`, in a function or a function type
  (`type F = (test: number) => void`), is a declaration of its name too, so
  calls to `test` in that file are read as skipped.
- Only `test` is recognized from `node:test`. `import { it } from 'node:test'`,
  the same function under another name, and `import test = require('node:test')`
  are not followed, so a case that calls them is not credited. Import `test`.
- A `{ only: true }` option is not read as a skip. No runner in this repository
  uses `--test-only`.
- A comma expression as an alias (`const it = (0, test)`) is not followed, so
  calls through it are not credited.
- A command run inside a function that a case calls by name, such as
  `const run = async () => { await cli(['seller', 'start']); }; await run();`,
  is not credited: only the one function passed to a `test` or `suite` call
  counts. Move the command call into the test body. A function held in a `const`
  that reaches a skip only through another call (`const sub = () => makeSkip()`)
  is not followed.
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
- The pending ratchet reads only `tests/lab/cli-e2e-*` files and the
  `tests/support/cli-e2e-*.ts` helpers. A file outside that pattern, even one a
  support helper calls, is not read by the ratchet. A case in another lab file
  that becomes ungated is not flagged, so its command stays pending; the command
  is never reported as covered by it.
- The check does not read `buyer.run({ argv: [...] })`, or an array built with a
  spread (`[...['buyer'], 'sellers']`), as a command path.
- The literal rule does not know a receiver's type, so ordinary code can be
  flagged: `headers.get('name')` and `err.message.includes('list')` are reported
  because `name` and `list` are command words. Such a line gets a reviewed site
  or another spelling; the reviewed-site count grows with the words.
- A word passed as a plain call argument is not reported, such as
  `register('seller', run)` or `commands.push({ name: 'seller' })`. Neither is a
  word key of an object literal indexed by an argument
  (`{ seller: run }[args[0]]`), a regular expression tested against an argument
  (`/^seller$/.test(args[0])`), a method looked up by element access
  (`args['includes']('seller')`), or a tagged template
  (`` run`gyblos seller` ``).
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
