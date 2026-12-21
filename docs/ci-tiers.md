# CI tiers

What hosted verification runs, and when. The workflows are
[ci.yml](../.github/workflows/ci.yml),
[desktop-packages.yml](../.github/workflows/desktop-packages.yml),
[desktop-platforms.yml](../.github/workflows/desktop-platforms.yml),
[release-seller-image.yml](../.github/workflows/release-seller-image.yml),
[security.yml](../.github/workflows/security.yml),
[semgrep.yml](../.github/workflows/semgrep.yml),
[pr-body.yml](../.github/workflows/pr-body.yml),
[ai-security-baseline.yml](../.github/workflows/ai-security-baseline.yml) and
[ai-security-review.yml](../.github/workflows/ai-security-review.yml), whose
request trigger was removed, so it cannot run. The change selector behind the CI
tiers is [ci-changes.sh](../.github/scripts/ci-changes.sh).

## The tiers

| Tier                          | Trigger                                         | Runs                                                                                                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request (the merge gate) | A PR into `develop` or `main`                   | `changes`, `static` and `static-tools`, `test` (3 shards), `lab` (3 shards), `build`, `windows` (the `gyblos` CLI smoke and Windows tests); a PR into `develop` runs only the affected ones ([below](#tests-follow-the-change)), `check` |
| Merge queue                   | A `merge_group` check request for `develop`     | The same jobs as a pull request with a code change, on the combined tree the queue builds. Only the affected tests, `build` and `windows` ([below](#tests-follow-the-change)); the docs-only static subset never applies                 |
| Post-merge                    | A push to `develop`                             | `changes`, the same `static` and `static-tools` checks, `lab` with only the CLI end-to-end tests, `check`                                                                                                                                |
| Nightly                       | `schedule` (`17 3 * * *`) on the default branch | The full pull-request matrix, including the Windows CLI smoke                                                                                                                                                                            |
| Release                       | A push to `main` (a merged release PR)          | The full matrix                                                                                                                                                                                                                          |
| Release tag                   | A `v*` tag                                      | `release-seller-image.yml` builds and signs the seller image and the packaged seller and calls `desktop-packages.yml`; no test suite runs for the tag                                                                                    |
| Manual                        | Actions > Run workflow                          | `desktop-platforms.yml`, `desktop-packages.yml`, `ai-security-baseline.yml`                                                                                                                                                              |

The pull-request tier decides whether a change may enter the merge queue, and
the merge-queue tier decides whether it lands: every required status context
(`CI / check`, `Security / Secrets`, `Security / Dependencies`,
`Static analysis / Semgrep CE`) is produced by both. A queue entry tests the
combined tree that would land on `develop`. The post-merge tier then only proves
that the merged tree still typechecks, lints and runs its CLI end-to-end suite,
without repeating the sharded suites. `develop` is the default branch, which is
where the `schedule` trigger fires from, so the nightly runs on the merged tree
once a day.

## Where each check runs

| Check                                                                         | Pull request                   | Merge queue                    | Post-merge                | Nightly | Push to `main`                           |
| ----------------------------------------------------------------------------- | ------------------------------ | ------------------------------ | ------------------------- | ------- | ---------------------------------------- |
| `check` (the required context)                                                | yes                            | yes                            | yes                       | yes     | yes                                      |
| `static`, `static-tools`: typecheck, lint, ratchets, tooling tests, docs site | yes, or the docs-only subset   | yes                            | yes                       | yes     | yes                                      |
| Product suites, `tests/*` and `packages/*/test`                               | affected files, up to 3 shards | affected files, up to 3 shards | no                        | yes     | yes                                      |
| Lab suites                                                                    | affected files, up to 3 shards | affected files, up to 3 shards | CLI end-to-end tests only | yes     | yes                                      |
| Desktop and packaged-seller build                                             | when affected                  | when affected                  | no                        | yes     | yes                                      |
| Windows job (`npm install -g` smoke and three Windows test files)             | when affected                  | when affected                  | no                        | yes     | yes                                      |
| Security scans (`security.yml`, `semgrep.yml`)                                | yes                            | yes                            | yes                       | no      | yes                                      |
| Desktop packaging and signing (`desktop-packages.yml`)                        | no                             | no                             | no                        | no      | no; it runs for a release tag or by hand |
| Cross-platform wallet and backup exchange (`desktop-platforms.yml`)           | no                             | no                             | no                        | no      | manual before distribution               |

The two static jobs are the old `static` job split in two so the merge gate is
not serialized behind one lint step: the whole tree is linted once, by the
`warnings:check` ratchet in `static-tools`, which prints every finding when it
meets a lint error or a warning total over the budget. The typecheck, Worker
bundles, formatting, `typescript:check` and `skills:check` sit in `static`.
`check` aggregates both. Neither job has a job-level condition, and a check runs
in exactly one of them.

## Tests follow the change

A pull request into `develop` and its merge queue entry run only what the change
can affect. [affected-tests.ts](../tooling/affected-tests.ts) runs in the
`changes` job: it reads every import, repository path and file name written in
the TypeScript and shell sources, follows them back from the changed files, and
selects the test files it reaches. Naming a directory or a glob counts as using
every file under it. The same walk decides whether `build` and `windows` run and
how many `test` and `lab` shards start; a suite with no selected file starts
none. `static` and `static-tools` always run.

Everything runs when the change touches a lockfile, a patch, a `tsconfig`, a
`package.json` beyond added exports, the CI workflow, its scripts or the
selector, or a data file nothing names. Release pull requests into `main`,
pushes to `main` and the nightly run never select: they run everything.

The walk is static. A test that reaches a file whose name is computed at run
time is not selected for that file; write the file name as a literal so it is.
The nightly run is the backstop.

A pull request that only changes `apps/docs` also runs the cheap static subset
(`comments:check`, `typescript:check`, prettier, `cli-e2e:check`) instead of the
full static checks. A merge queue entry never takes that subset.

## What every push to `develop` no longer verifies

A merge commit on `develop` is not re-run through the sharded product and lab
suites, the desktop build or the Windows CLI smoke. Those the change affects ran
on its merge queue run, which tests the tree that lands. A change that only
appears when a queued pull request meets the tree ahead of it is caught by that
queue run. The nightly full run covers the merged tree within a day.

`desktop-packages.yml` no longer runs on pull requests, so a change under
`apps/desktop/scripts/` is verified by the desktop build in `build` and by
`desktop-platforms.yml` (manual) until a release packages it.

The AI review workflows (`ai-review-state.yml`, `ai-review-request.yml`) were
removed: they only reset `ai-review:*` labels on release pull requests, and the
review that consumed them is disabled. Re-enabling `ai-security-review.yml`
needs a new request trigger from the default branch.
