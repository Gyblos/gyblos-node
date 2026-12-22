# ADR 0042: Land develop pull requests through the merge queue

- Status: Accepted, amended by [ADR 0045](0045-affected-tests.md)
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

`develop` required an up-to-date branch. Every merge sent the other ready pull
requests back for another full CI round, so a queue of ready work moved one
merge per round. GitHub's merge queue tests each entry on the combined tree
instead, but it only accepts required checks that report on `merge_group`
events.

## Decision

`develop` lands pull requests through GitHub's merge queue, with merge commits
only. Each queue entry runs the required checks (`CI / check`,
`Security / Secrets`, `Security / Dependencies` and
`Static analysis / Semgrep CE`) on the combined tree with the full suite. The
docs-only subset never applies to a queue entry, because that tree can contain
code the pull request alone did not change. Every
`github.event.pull_request.base.sha` read in the required workflows sits beside
a `github.event.merge_group.base_sha` fallback. In the required workflows,
`github.base_ref` and `github.head_ref` are read in three places only: the
selector's `TARGET` at `ci.yml:43`, which its pull_request branch alone uses,
and the two `COMMENT_BASE_SHA` lines at `ci.yml:100` and `:122`. Those
expressions test `github.ref` and `github.base_ref` against `main` first; on a
merge_group run both tests are false, so they fall through to the fallback.

## Consequences

- A pull request no longer needs a branch update or a new CI round because
  `develop` moved. Each queue entry costs one full run.
- Queue throughput is one full run per entry. A later change may use the
  docs-only subset for a combined diff that is docs-only.
- The queue tests the tree that lands. The post-merge push to `develop` repeats
  the static checks and only the CLI end-to-end lab files, in three shards.
- Auto-merge stays disabled. A pull request joins the queue through an explicit
  `pnpm merge-queue:enqueue <n> <SHA>`, which calls GraphQL `enqueuePullRequest`
  with `expectedHeadOid`, after its checks have passed. The earlier command, a
  GitHub CLI merge with a head-match flag, was refused on this repository with
  "Auto merge is not allowed", so it was replaced.

## Alternatives considered

- Keep the up-to-date rule. Every merge keeps forcing a full round on each ready
  pull request.
- Use GitHub auto-merge. The repository keeps auto-merge disabled, so it would
  need a separate exception.
- Use the docs-only subset for queue entries. Rejected for now, because the
  combined tree is not the pull request's own tree.
