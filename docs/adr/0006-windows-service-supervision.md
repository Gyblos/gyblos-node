# ADR 0006: Supervise the Windows seller service in a per-home child process

- Status: Accepted
- Date: 2026-12-09
- Owners: Gyblos maintainers

## Context

The Windows seller service is a per-account scheduled task started at logon.
That task can start a command, but it does not own the seller-specific
environment file, child output log, bounded restart behavior or graceful stop
ordering. The service also needs a control path whose initial name an
unprivileged local account cannot predict before the first listen and whose stop
writes are restricted to trusted local principals.

## Decision

`gyblos service-run --home <dir> --config <file>` is the Windows service's
per-home supervisor. The scheduled task starts it at logon. It runs
`gyblos seller start` as a child with `seller.env`, `GYBLOS_HOME` and
`GYBLOS_CONFIG`, appends the child output to `service.log`, restarts it after a
failure, and gives up after too many consecutive failures in the same way a
service manager start limit does.

A `stop` request through the supervisor's named pipe asks the daemon to stop
like a first Ctrl-C and kills it only after the stop timeout. One supervisor
owns a home: a second supervisor finds the pipe taken and exits. The pipe name
carries a random secret kept in the private home. Before the first listen, that
anti-squatting entropy makes it impractical for another unprivileged local
account to compute the name and claim the pipe. After the pipe exists, its name
can be enumerated locally; write access is the operating-system named-pipe DACL
boundary. The platform default grants full control to the creator owner,
LocalSystem and administrators, so an unprivileged non-owner cannot write the
stop request. LocalSystem and administrators are trusted and outside that
unprivileged-local-account boundary.

## Consequences

Changes to the Windows service must preserve the per-home pipe ownership,
private pre-start pipe-name entropy, restrictive write DACL, bounded restart
behavior, service log ownership and graceful-stop ordering. Because the pipe
name is persistent and enumerable while the pipe exists, this entropy does not
prevent a local account from precreating that name before a later supervisor
start; that restart-squatting denial of service is outside the boundary this
design provides and requires a separate product change. Renaming the seller
command does not change that supervision contract.

## References

- [Windows service supervisor](../../apps/node/src/service-run.ts)
- [Windows service registration](../../apps/node/src/service-windows.ts)
- [Seller daemon startup](../../apps/node/src/daemon.ts)
