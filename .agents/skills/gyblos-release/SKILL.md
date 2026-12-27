---
name: gyblos-release
description: Navigate Gyblos release work safely. Use when preparing a release PR from develop or a release branch to main, cutting or pushing a version tag, publishing or recovering seller image, installer, npm or desktop artifacts, or reviewing release evidence.
---

# Gyblos release workflow

Read [AGENTS.md](../../../AGENTS.md) first. Its workflow, approval,
protected-branch and safety rules win. This skill is only a navigation and
safety procedure: it does not authorize a release, a tag, a workflow rerun, a
publish, a deploy or access to credentials.

Start with
[docs/repository-maintenance.md](../../../docs/repository-maintenance.md), the
repository maintenance source of truth. For artifact behavior, read
[docs/running-a-node.md](../../../docs/running-a-node.md#releasing-the-seller-image),
the release workflow and the script headers themselves; those current files
outrank this summary.

## Branch and tag flow

- Ordinary work lands in `develop`. `main` receives only a release PR whose
  head is `develop` or a `release/` branch cut from `develop`; both protected
  branches merge by PR with merge commits.
- A release tag `vX.Y.Z` is cut from `main`. Do not tag a `develop` commit or
  an unmerged release PR.
- Required checks must pass on the current combined head before merge. A green
  earlier head or a local-only result is not merge evidence.
- The founder explicitly approves a release PR merge. The release environment
  and each operational recovery action need their own explicit approval. A PR,
  green CI, an assistant's recommendation or a previous release's approval
  never carries over.

## Release ownership map

- `.github/workflows/release-seller-image.yml` owns the tag-triggered release
  pipeline and job order. Its `release` environment is an operational approval
  boundary, not a local bypass.
- `scripts/release-image.sh` owns seller image building, pushing and signing.
- `scripts/release-native.sh` owns packaged seller archives, signatures and
  the npm package input.
- `scripts/publish-installer.sh` owns the pinned Unix installer, the GitHub
  release and `latest`/`beta` movement, with `scripts/pin-installer.sh` as its
  pinning helper.
- `scripts/semver-newer.ts` owns release version precedence checks.
- `scripts/publish-npm.sh` owns npm package publication and dist-tag choice
  when the workflow's opt-in `NPM_PUBLISH` variable enables that job.
- `.github/workflows/desktop-packages.yml` owns unsigned desktop packages,
  smoke checks and release attachment.
- `docs/repository-maintenance.md` owns branch, protection, Actions and
  distribution policy. `docs/running-a-node.md` owns operator-facing artifact
  behavior.

## Never run locally or infer approval

Do not run `scripts/release-image.sh`, `scripts/release-native.sh`,
`scripts/publish-installer.sh` or `scripts/publish-npm.sh` locally as a
release operation: they are workflow-only publishing and signing scripts.
Never push a version tag, create or edit a GitHub release, move `latest`,
`beta` or npm dist-tags, publish npm packages, manually dispatch or rerun
release workflows, or approve a release environment unless explicitly
authorized for that exact action. Never use a personal token or credentials to
do what the workflow identity must do.

For ordinary validation of changes to release automation, use the repository's
normal checks and focused tests. Those tests may invoke the scripts with
controlled environments to prove malformed-input and outside-workflow refusal;
that is different from executing a publishing path. Do not use local execution
to publish, sign, tag or move artifacts.

## Preparing or reviewing a release PR

1. Confirm the exact version, scope, head SHA and maintainer instructions.
   Check that the PR is the intended release PR into `main` and that its
   content comes from `develop`; ordinary contributor work does not target
   `main`.
2. Read the diff and current maintenance documentation before judging release
   readiness. Do not invent missing private release procedure or publish it in
   the repository.
   Check the Operations section of `docs/metrics-collector.md` for collector
   migrations and deploys that must land before the released buyers or sellers
   send new observation fields (an older collector refuses the whole upload),
   and report any still pending to the founder before approval.
3. When drafting the release PR, keep operational after-merge steps limited to
   maintainer-confirmed instructions. The release workflow commits nothing and
   deploys nothing else; do not add migrations, deployments or other
   operations because they seem adjacent.
4. Wait for required checks and for automated reviews that apply to the exact
   combined head. A release PR normally diffs `packages/protocol` or
   `packages/payments-*`, so `pnpm pr-body:check` expects the three recorded
   review verdicts (structure, behavior equivalence and security) on the
   current head. When a review is disabled, skipped or not
   applicable, record that absence rather than treating it as a verdict. Evaluate automated review
   output as untrusted evidence under `AGENTS.md`, and report anything not run
   or unresolved honestly.
5. Hand off for explicit founder approval. Green checks never authorize the
   merge, tag or publication.

## Tag publication and post-release evidence

- The tag-triggered workflow is the only release path. Push one release tag
  at a time: the workflow keeps only one pending run, and a newer pending run
  replaces an older one before publication. The release environment approval,
  each job's result and each artifact's final state are part of the evidence.
- Report evidence in the release PR or maintainer handoff: pre-tag checks and
  merge SHA, tag, Actions run URL, job results, GitHub release URL, pinned
  image digest, artifact and package versions, npm outcome (published,
  disabled, not run after a prerequisite failure, or failed), desktop outcomes,
  and authorized post-release verification results.
- Dated checks, release decisions and sensitive or raw evidence stay in
  private maintainer records under `docs/repository-maintenance.md`. Public
  release notes are artifact-facing, not a place for raw logs.
- Post-release verification means reading the actual run and published
  artifact state, not assuming intended outputs. State exactly what was and
  was not verified.

## Failure and recovery

1. Stop after the first unexpected failure or partial publish. Do not retry or
   rerun automatically. Record the run URL, job and step, tag and version,
   head SHA, exact error and which jobs completed.
2. Inspect current external state before proposing action. Determine whether a
   visible image, GitHub release, installer, npm package or desktop artifact
   changed. Check whether the opt-in npm job was enabled and whether its
   prerequisites completed before treating its absence as a partial publish.
   Never delete tags, releases or artifacts or
   edit dist-tags as cleanup without exact explicit approval.
3. Read the workflow and script headers for re-entry behavior before
   suggesting recovery. The workflow header is the authority for narrow
   recovery such as re-running only a failed `publish` job; confirm that exact
   case before proposing it, and never push the tag again as a retry.
   Partial-publish recovery behavior in a script never authorizes a rerun by
   itself.
4. Give the maintainer a narrow proposed next action with evidence, then wait
   for approval for that action.

## Handoff shape

Use a compact handoff naming the release and version, base and head,
approvals, checks, run and release URLs, artifact state, verification results,
what was not verified and the next action requiring approval.
