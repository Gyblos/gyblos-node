# ADR 0006: Supervise the Windows seller service in a per-home child process

- Status: Accepted
- Date: 2026-12-09
- Owners: Gyblos maintainers

## Context

The Windows seller service is a per-account scheduled task started at logon.
That task can start a command, but it does not own the seller-specific
environment file, child output log, bounded restart behavior or graceful stop
ordering. The service also needs a control path whose name an unprivileged local
account cannot predict before each supervisor listen and whose stop writes are
restricted to trusted local principals.

## Decision

`gyblos service-run --home <dir> --config <file>` is the Windows service's
per-home supervisor. The scheduled task starts it at logon. It runs
`gyblos seller start` as a child with `seller.env`, `GYBLOS_HOME` and
`GYBLOS_CONFIG`, appends the child output to `service.log`, restarts it after a
failure, and gives up after too many consecutive failures in the same way a
service manager start limit does.

A `stop` request through the supervisor's named pipe asks the daemon to stop
like a first Ctrl-C and kills it only after the stop timeout. The daemon also
treats the supervisor IPC channel's disconnect as a shutdown request, so a
crashed supervisor does not leave its child serving without control. One
supervisor owns a home: it holds a process lock in the private home for its
lifetime. A second supervisor that finds a live lock owner exits; a stale lock
is taken over only when its recorded owner on this host is dead, and a lock
state the process-lock primitive cannot judge fails startup instead of weakening
ownership. The pipe name carries a random secret kept in the private home. On
every start the supervisor chooses a fresh random secret and atomically
publishes it there once the pipe listens. A name recorded while an earlier
supervisor ran therefore does not name the next supervisor's pipe, and
precreating it does not deny startup. `EADDRINUSE` on the fresh pipe is a
startup failure, not proof that another supervisor owns the home.

The supervisor removes any earlier publication before listening and withdraws
its own publication before closing the pipe during an orderly shutdown. If that
withdrawal fails, the supervisor preserves its lock file as post-lock evidence
instead of releasing it; a later start takes the dead owner's lock over. The
process-lock owner record carries the pipe secret chosen for that start, and
status, restart and uninstall use the pipe file only while a live same-host lock
owner's secret matches the publication. A copied name left by a crash and then
precreated therefore does not make its squatter the control plane, even in the
interval before the next supervisor replaces the earlier publication. Services
installed before the process lock have no ownership marker. Only while migrating
one of those services, restart or uninstall may make one legacy stop attempt
through an unmarked pipe, and status may probe it as a read-only liveness check,
if Task Scheduler still reports that service's task running and no service lock
file or takeover marker exists. Any malformed, foreign, dead or otherwise marked
lock state remains fail-closed, and an unmarked pipe whose task is stopped is
never trusted. The first lock-holding supervisor then restores the
ownership-bound control plane. Windows can momentarily report a live pipe as
absent while its pipe instances are recycled, so control connects retry that
transient absence for a small bounded interval. Shutdown waits for the pipe
server and its accepted connections to close before the supervisor exits.
Control input is bounded to the fixed stop request size. A lock-owned supervisor
confirms a stop only after the seller has stopped, and the matching control
client treats a close without that confirmation as a failed stop. The pre-lock
migration attempt keeps close-only semantics because those supervisors cannot
send the confirmation. That close is only a stop signal, not proof. Even a
confirmed stop happens before the supervisor finishes cleanup and releases its
lock, so removal still requires Task Scheduler to report the task gone within
the same bounded wait used by restart. Connections that have not completed a
stop request are capped and expire quickly, and control connects, including
transient-absence retries, remain inside the caller's stop deadline. Task
Scheduler's queued and unknown states are not evidence that a service is gone;
when a stop cannot be confirmed, uninstall fails closed instead of deleting a
task whose seller may still run. Each state probe is itself bounded, so a hung
Task Scheduler answer cannot stretch those waits.

After the pipe exists, its name can be enumerated locally; write access is the
operating-system named-pipe DACL boundary. The platform default grants full
control to the creator owner, LocalSystem and administrators, so an unprivileged
non-owner cannot write the stop request. The same platform default can still let
a non-owner open a read-only connection. The pending-connection cap and idle
expiry bound the resources such a connection can hold, but they cannot
authenticate the client or guarantee control availability while a local attacker
continuously occupies every pending slot. Tightening that DACL needs
platform-native pipe security support and remains a separate hardening question
outside this pipe-name squatting decision. LocalSystem and administrators are
trusted and outside that unprivileged-local-account boundary.

## Consequences

Changes to the Windows service must preserve per-home ownership through the
private process lock, private per-start pipe-name entropy, the restrictive write
DACL, bounded restart behavior, service log ownership and graceful-stop
ordering. A recorded pipe name can still be precreated after its supervisor
exits, but it is then stale and must never be reused for a later start or
trusted as the control plane unless it matches the current live lock owner. The
pre-lock migration exception is deliberately narrow: a running task is the only
evidence that the older supervisor still owns its persistent pipe, and a
squatter that wins the tiny crash-and-state-transition race can still make that
one legacy stop attempt fail or delay migration, but the close alone cannot
authorize removal. It never applies after the task is stopped or once the
service has started under the lock. The process lock inherits the primitive's
PID-plus-host identity limit: operating-system PID reuse can make a dead owner
look live until the unrelated process exits. Renaming the seller command does
not change that supervision contract.

## References

- [Windows service supervisor](../../apps/node/src/service-run.ts)
- [Windows service pipe state](../../apps/node/src/service-pipe.ts)
- [Windows service registration](../../apps/node/src/service-windows.ts)
- [Private process locks](../../packages/runtime/src/private-file.ts)
- [Seller daemon startup](../../apps/node/src/daemon.ts)
