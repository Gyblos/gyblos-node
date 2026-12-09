# ADR 0007: Exit startup refusals as failures for supervision

- Status: Accepted
- Date: 2026-12-09
- Owners: Gyblos maintainers

## Context

The seller daemon can refuse startup with a static, operator-actionable code
after some resources have already been opened. systemd, launchd, the Windows
service supervisor and container supervision all use the child process exit
status to decide whether a start failed and whether their restart policy
applies. If the daemon printed the refusal but then remained alive because a
startup handle was still open, or exited successfully, that supervision could
treat a refused seller as a running or cleanly stopped service.

## Decision

A startup refusal with a static code is written as one concise line and then
terminates the process nonzero, like the unhandled startup rejection it
replaces. The daemon must not keep the process alive only because startup left a
handle open; supervision must observe the refusal as a failed start so its
restart policy applies.

## Consequences

Changes to daemon startup error handling must preserve the nonzero exit for
static startup refusals even when partial startup opened resources. No error
handling may convert the refusal into a successful exit or leave the process
running without a seller.

## References

- [Seller daemon startup refusal](../../apps/node/src/daemon.ts)
- [Cross-platform service registration](../../apps/node/src/service.ts)
- [Windows service supervisor](../../apps/node/src/service-run.ts)
