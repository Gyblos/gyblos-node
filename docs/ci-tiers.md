# CI tiers

What hosted verification runs, and when. The workflows are
[ci.yml](../.github/workflows/ci.yml),
[desktop-packages.yml](../.github/workflows/desktop-packages.yml),
[desktop-platforms.yml](../.github/workflows/desktop-platforms.yml),
[release-seller-image.yml](../.github/workflows/release-seller-image.yml),
[security.yml](../.github/workflows/security.yml),
[semgrep.yml](../.github/workflows/semgrep.yml) and
[pr-body.yml](../.github/workflows/pr-body.yml). The change selector behind the
first three tiers is [ci-changes.sh](../.github/scripts/ci-changes.sh).

## The tiers

| Tier                          | Trigger                                         | Runs                                                                                                                                        |
| ----------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request (the merge gate) | A PR into `develop` or `main`                   | `changes`, `static`, `test` (3 shards), `lab` (3 shards), `build`, `windows-package` and `windows` when the diff can reach Windows, `check` |
| Post-merge                    | A push to `develop`                             | `changes`, the same `static` checks, `lab` with only the CLI end-to-end tests, `check`                                                      |
| Nightly                       | `schedule` (`17 3 * * *`) on the default branch | The full pull-request matrix, including the full Windows path                                                                               |
| Release                       | A push to `main`, a release tag                 | The full matrix; `release-seller-image.yml` and `desktop-packages.yml` package and sign                                                     |
| Manual                        | Actions > Run workflow                          | `desktop-platforms.yml`, `desktop-packages.yml`, `ai-security-baseline.yml`                                                                 |

The pull-request tier decides whether a change may land and is the only tier
with a required status context. The post-merge tier only proves that the merged
tree still typechecks, lints and runs its CLI end-to-end suite; it does not
repeat the sharded suites. `develop` is the default branch, which is where the
`schedule` trigger fires from, so the nightly runs on the merged tree once a
day.

## Where each check runs

| Check                                                               | Pull request                         | Post-merge                | Nightly | Release                    |
| ------------------------------------------------------------------- | ------------------------------------ | ------------------------- | ------- | -------------------------- |
| `check` (the required context)                                      | yes                                  | yes                       | yes     | yes                        |
| Static checks, typecheck, lint, docs site                           | yes                                  | yes                       | yes     | yes                        |
| Product suites, `tests/*` and `packages/*/test`                     | yes, 3 shards                        | no                        | yes     | yes                        |
| Lab suites                                                          | yes, 3 shards                        | CLI end-to-end tests only | yes     | yes                        |
| Desktop and packaged-seller build                                   | yes                                  | no                        | yes     | yes                        |
| Windows tests (package and installer path)                          | only when the diff can reach Windows | no                        | yes     | yes                        |
| Security scans (`security.yml`, `semgrep.yml`)                      | yes                                  | yes                       | no      | yes                        |
| Desktop packaging and signing (`desktop-packages.yml`)              | no                                   | no                        | no      | yes                        |
| Cross-platform wallet and backup exchange (`desktop-platforms.yml`) | no                                   | no                        | no      | manual before distribution |

## What every push to `develop` no longer verifies

A merge commit on `develop` is not re-run through the sharded product and lab
suites, the desktop build or the full Windows path. Those ran on the pull
request that produced it, and the nightly full run covers the merged tree within
a day. A change that only appears when two branches meet is caught by the
nightly, not by the merge push.

`desktop-packages.yml` no longer runs on pull requests, so a change under
`apps/desktop/scripts/` is verified by the desktop build in `build` and by
`desktop-platforms.yml` (manual) until a release packages it. Desktop packaging
runs only when a release is cut.

The AI review workflows (`ai-review-state.yml`, `ai-review-request.yml`) were
removed: they only reset `ai-review:*` labels on release pull requests, and the
review that consumed them is disabled.
