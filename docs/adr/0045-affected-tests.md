# ADR 0045: Run only what a change affects before it reaches main

- Status: Accepted
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

Each pull request into `develop` ran every suite, and its merge queue entry ran
them again. With a few entries queued, jobs waited for runners longer than some
of them ran, whatever the change touched.

## Decision

Pull requests into `develop` and their merge queue entries run the static checks
and only the tests, builds and Windows job the change affects, as described in
[CI tiers](../ci-tiers.md#tests-follow-the-change). Pull requests into `main`,
pushes to `main` and the nightly run execute everything. This amends
[ADR 0042](0042-develop-merge-queue.md), where a queue entry ran the full suite.

## Consequences

- A change to a widely used module still runs most of the suites.
- The selection is static analysis and can miss a dependency. Such a break can
  reach `develop` and appear in the nightly run or the release pull request.
- `check` fails when a selected job did not succeed or an unselected one ran.

## Alternatives considered

- Hand-written path filters per suite. They go stale without a failing check.
- A full run in the queue only. It keeps the runner wait the change removes.
