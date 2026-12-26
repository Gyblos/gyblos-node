# Repository maintenance

How the public repository is maintained: who reviews and approves changes, the
branch model, the hosted checks and how dependencies are updated. Contributors
follow [CONTRIBUTING.md](../CONTRIBUTING.md); the binding rules are in
[AGENTS.md](../AGENTS.md#workflow-and-merges).

Repository setup and visibility procedures are a maintainer procedure kept
outside the repository. Keep dated checks, audit results and release decisions
in private maintainer records; never publish sensitive findings or raw logs
here.

## Review and approval

Contributors provide a bounded change, a reproduction and exact validation.
Maintainers triage issues, publish the decisions contributors need, arrange the
independent reviews that `AGENTS.md` scopes to the touched paths, and obtain the
founder's explicit approval before merging. Merge with merge commits. CI, an
assistant or an open PR never implies approval.

`CODEOWNERS` routes review to the maintainer. It does not replace those reviews.
With one maintainer, branches require a PR and successful checks, not a second
human approval; revisit required review counts when another maintainer joins.
Grant the minimum permissions needed, review access before increasing it and
require MFA for accounts with sensitive access. Never share an account or token
for review.

Issues provide general support and design discussion. Maintain labels for bugs,
documentation, proposals, help wanted and good first issues. Label a task for
new contributors only when it has context, non-goals and an observable
completion criterion. Support and security response are best effort, with no
fixed deadline.

## Branch model and releases

- **`develop`** is the integration branch. Every PR targets it.
- **`main`** receives only release PRs from `develop` or a `release/` branch cut
  from `develop`.
- **Release tags** (`vX.Y.Z`) are cut from `main`. Pushing a tag runs
  `release-seller-image.yml`, which builds, pushes and signs the seller image,
  builds the packaged seller and attaches the desktop packages to that release.
  Publishing the npm package is a separate, opt-in job.

Both `develop` and `main` are protected: changes arrive only through PRs, with
merge commits, and the required checks must pass on the current head. Direct
pushes, force pushes and branch deletion are blocked.

## Merge queue

`develop` lands pull requests through GitHub's merge queue; the queue covers
`develop` only. The queue builds each entry on the current `develop` tip and
runs the four required checks on that combined tree (the `merge_group` event). A
pull request therefore needs no branch update or new CI round just because
`develop` moved. The queue merges with merge commits only.

Add a pull request once its required checks have passed on its exact head:

```sh
pnpm merge-queue:enqueue <n> <SHA>
```

The script checks that the pull request is still at `<SHA>`, enqueues it through
GitHub's `enqueuePullRequest` mutation with `expectedHeadOid` set to `<SHA>`,
and then reads back the pull request head that the queue returns for the entry.
If that head is not `<SHA>`, or the queue does not return one, the script exits
with an error: check the merge queue, and remove the entry unless it is at
`<SHA>`. If the enqueue request itself fails, the error says the entry may
already be queued and gives the same instruction. Failed `gh` calls report their
command and exit code only, not `gh`'s output, so run `gh` yourself to see its
message. The script never enables auto-merge. This repository keeps auto-merge
disabled, and the GitHub CLI's merge command tried to enable auto-merge here,
which the repository refuses, so do not use it to join the queue. Each addition
still needs the founder's explicit approval for that pull request.

When an entry fails, the queue removes it and the pull request stays open. Read
the failed `merge_group` run's log, push the fix as a new commit and add the
pull request again. Rerun a failed job only for a known flake, as for any CI
run.

## Workflows

| Workflow (file)                                   | Runs on                                                                                   | Required |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------- |
| CI (`ci.yml`)                                     | PRs into `develop` and `main`, pushes to both, merge queue entries for `develop`, nightly | yes      |
| Security (`security.yml`)                         | PRs into and pushes to `develop` and `main`, merge queue entries for `develop`            | yes      |
| Static analysis (`semgrep.yml`)                   | PRs into and pushes to `develop` and `main`, merge queue entries for `develop`            | yes      |
| AI security review (`ai-security-review.yml`)     | None: its request trigger was removed                                                     | no       |
| AI security baseline (`ai-security-baseline.yml`) | Manual                                                                                    | no       |
| Desktop packages (`desktop-packages.yml`)         | Manual and release tags                                                                   | no       |
| Desktop platforms (`desktop-platforms.yml`)       | Manual                                                                                    | no       |
| Release seller image (`release-seller-image.yml`) | Release tags                                                                              | no       |
| PR body (`pr-body.yml`)                           | PRs into `develop` and `main`, on open, edit and push                                     | no       |

The required check contexts are `CI / check`, `Security / Secrets`,
`Security / Dependencies` and `Static analysis / Semgrep CE`. `CI / check`
passes only when every CI part (static checks and the docs site, tests, lab,
build and the Windows jobs) succeeded or was skipped. A merge queue entry needs
the same four contexts on its `merge_group` run.

- **CI** is split into tiers: a pull request runs the merge gate, a merge queue
  entry runs what the change affects on the combined tree, a push to `develop`
  runs typecheck and lint, and a nightly scheduled run repeats the full matrix.
  [CI tiers](ci-tiers.md) lists every check and the tier that runs it.
- **CI** runs Linux checks plus targeted Windows checks. On the full Windows
  path, Linux builds the package while Windows installs dependencies and runs
  its desktop tests. A Windows-only rerun uses the same run's latest package
  attempt if it succeeded and its artifact is still available. If the package
  was rebuilt without rerunning Windows, or the artifact expired, rerun all CI
  jobs to build and test the same package. After a package failure, rerun all
  failed jobs so Linux retries the build. A Windows-only retry can wait up to 19
  minutes 30 seconds because a previous failure and a replacement job that
  GitHub has yet to list look the same to the Windows runner.
- **Security** scans every commit a PR or push introduces with Gitleaks default
  rules, full redaction and no allowlist or baseline. Its dependency audit
  includes development dependencies and blocks high and critical advisories; an
  unavailable advisory service fails the check. Triage applicability before
  changing dependencies, and never hide a result with a forced bulk upgrade.
- **PR body** checks that a pull request description links the issue it resolves
  (`Closes #N` or `Part of #N`) or states that no issue exists, and that it
  records one independent review verdict per reviewer on the current head, three
  for a PR touching `packages/payments-*` or `packages/protocol`; a release PR
  into `main` normally diffs those packages and so carries the three verdicts.
  It reports the review depth as not run rather than passing when it cannot read
  the changed files or the head. It is advisory until the founder promotes it to
  a required check context. The workflow runs `node tooling/pr-body.ts` on
  the pinned Node runtime with full Git history and no dependency install.
- **Static analysis** checks the tracked JS/TS/TSX snapshot against reviewed
  local Semgrep CE rules ([static-analysis.md](static-analysis.md)). Its stated
  coverage limits do not replace trust-boundary review or synthetic regressions.
- **AI review** workflows run an optional model-based security review of release
  PRs and manual baselines; see
  [tooling/security-review/README.md](../tooling/security-review/README.md).
- **Desktop packages** builds, smokes and, for a release, attaches the desktop
  app on a manual dispatch or a release only. Its signing jobs run in the
  protected `desktop-signing` environment and sign the macOS package when the
  secrets and variables in [desktop-signing.md](desktop-signing.md) exist;
  otherwise it builds them unsigned.
- **Desktop platforms** runs the broader wallet and backup-exchange checks on
  macOS and Linux. Run it before distributing the desktop app and after wallet,
  backup or restore changes.

### Stacked pull requests

A stacked child PR (based on another branch) intentionally runs none of the
required workflows. It still needs exact-head local checks, the reviews its
paths require and separate founder approval. Merge a stack top-down into each
base. Add the bottom PR into `develop` to the merge queue only after its own
checks pass on its head; the queue run then checks the combined tree. A missing
or filtered check is not a passing check.

The branch filter reduces runs; it does not promise a single run. Opening,
updating or reopening the PR into `develop` can run workflows, as can the push
to `develop`. For a local-only task, new commits use `[skip ci]`; report remote
checks as not run, leave the PR open, and never bypass protections or trigger
workflows without authorization.

## Actions security

- Default Actions tokens are read-only and cannot approve PRs.
- Workflows from outside collaborators need approval before they run, on
  GitHub-hosted runners, with no secrets, write tokens or persistent
  credentials.
- Pin third-party actions by commit SHA.
- Never use `pull_request_target` to run PR code; see
  [tooling/security-review/README.md](../tooling/security-review/README.md).
- The Semgrep CE scanner runs with read permissions, without network access or
  credentials, and never builds or runs product source. Do not add secrets or
  environment credentials to the required checks.
- Keep auto-merge disabled. A pull request joins the merge queue only through
  the explicit `pnpm merge-queue:enqueue` command in
  [Merge queue](#merge-queue).

## Dependency updates

Dependabot proposes weekly npm and GitHub Actions updates, grouping minor and
patch versions. A proposal never authorizes an automatic merge.

The locally patched `@x402/svm` needs a maintainer-led update. The patch and its
upstream status are described in [payments.md](payments.md#local-x402svm-patch).
An automated upgrade can fail with `ERR_PNPM_UNUSED_PATCH` because it leaves the
patch for the previous version unused. That is an update-generation failure, not
a vulnerability or a broken install of the pinned version. Never delete the
patch, allow unused patches or add an ignore rule to make that update succeed. A
manual update must port the patch or show that upstream replaces it, keep the
recipient-distribution and recovery behavior, and pass the normal reviews and
checks. Triage any advisory separately.

## Distribution

Opening the source promises no stable release, binary distribution or backport
support. Before distributing desktop binaries, run the desktop platform and
backup-exchange checks, verify the actual keystore, review bundled licenses
([third-party-notices.md](third-party-notices.md)) and prepare a signing,
provenance and update policy. Keep experimental limitations visible in
[limitations.md](limitations.md).
