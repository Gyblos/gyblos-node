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

| Tier                          | Trigger                                         | Runs                                                                                                                                                           |
| ----------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request (the merge gate) | A PR into `develop` or `main`                   | `changes`, `static` and `static-tools`, `test` (3 shards), `lab` (3 shards), `build`, `windows` and `windows-package` when the diff can reach Windows, `check` |
| Post-merge                    | A push to `develop`                             | `changes`, the same `static` and `static-tools` checks, `lab` with only the CLI end-to-end tests, `check`                                                      |
| Nightly                       | `schedule` (`17 3 * * *`) on the default branch | The full pull-request matrix, including the full Windows path                                                                                                  |
| Release                       | A push to `main` (a merged release PR)          | The full matrix                                                                                                                                                |
| Release tag                   | A `v*` tag                                      | `release-seller-image.yml` builds and signs the seller image and the packaged seller and calls `desktop-packages.yml`; no test suite runs for the tag          |
| Manual                        | Actions > Run workflow                          | `desktop-platforms.yml`, `desktop-packages.yml`, `ai-security-baseline.yml`                                                                                    |

The pull-request tier decides whether a change may land. Every required status
context (`CI / check`, `Security / Secrets`, `Security / Dependencies`,
`Static analysis / Semgrep CE`) is produced by the pull-request tier; the
post-merge tier only proves that the merged tree still typechecks, lints and
runs its CLI end-to-end suite, without repeating the sharded suites. `develop`
is the default branch, which is where the `schedule` trigger fires from, so the
nightly runs on the merged tree once a day.

## Where each check runs

| Check                                                                         | Pull request                                                                | Post-merge                | Nightly                    | Push to `main`                           |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------- | -------------------------- | ---------------------------------------- |
| `check` (the required context)                                                | yes                                                                         | yes                       | yes                        | yes                                      |
| `static`, `static-tools`: typecheck, lint, ratchets, tooling tests, docs site | yes, or the docs-only subset                                                | yes                       | yes                        | yes                                      |
| Product suites, `tests/*` and `packages/*/test`                               | yes, 3 shards                                                               | no                        | yes                        | yes                                      |
| Lab suites                                                                    | yes, 3 shards                                                               | CLI end-to-end tests only | yes                        | yes                                      |
| Desktop and packaged-seller build                                             | yes                                                                         | no                        | yes                        | yes                                      |
| Windows tests                                                                 | yes; the packaged-seller and installer path when the diff can reach Windows | no                        | yes, the full Windows path | yes, the full Windows path               |
| Security scans (`security.yml`, `semgrep.yml`)                                | yes                                                                         | yes                       | no                         | yes                                      |
| Desktop packaging and signing (`desktop-packages.yml`)                        | no                                                                          | no                        | no                         | no; it runs for a release tag or by hand |
| Cross-platform wallet and backup exchange (`desktop-platforms.yml`)           | no                                                                          | no                        | no                         | manual before distribution               |

The two static jobs are the old `static` job split in two so the merge gate is
not serialized behind one lint step: the `pnpm lint` members are divided at the
two whole-tree ESLint passes (`eslint .` and the `warnings:check` ratchet, which
walks the tree a second time), which run in different jobs, and the checks that
were never inside `pnpm lint` (`typecheck`, `workers:check`, the docs site) sit
with the half they fit. `check` aggregates both. Neither job has a job-level
condition, and a check runs in exactly one of them.

A pull request that only changes `apps/docs` runs the cheap static subset
(`comments:check`, `typescript:check`, prettier, `cli-e2e:check`) and the CLI
end-to-end lab tests instead of the full suites.

## What every push to `develop` no longer verifies

A merge commit on `develop` is not re-run through the sharded product and lab
suites, the desktop build or the full Windows path. Those ran on the pull
request that produced it, and the nightly full run covers the merged tree within
a day. A change that only appears when two branches meet is caught by the
nightly, not by the merge push.

`desktop-packages.yml` no longer runs on pull requests, so a change under
`apps/desktop/scripts/` is verified by the desktop build in `build` and by
`desktop-platforms.yml` (manual) until a release packages it.

The AI review workflows (`ai-review-state.yml`, `ai-review-request.yml`) were
removed: they only reset `ai-review:*` labels on release pull requests, and the
review that consumed them is disabled. Re-enabling `ai-security-review.yml`
needs a new request trigger from the default branch.
