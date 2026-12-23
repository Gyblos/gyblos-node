# ADR 0052: A lock file always names its owner

- Status: Accepted
- Date: 2026-12-22
- Owners: Gyblos maintainers

## Context

A process killed between creating a lock file and writing its owner left an
empty file. Nobody could tell who held it, so every later process refused it for
ever. Three locks were worse: the buyer's identity state, the seller's public
sequence and the receipt journal used their own empty lock files, so a kill at
any moment of the update left one behind. With the identity lock left behind,
the buyer answered every question with an internal error, also after a restart.
The buyer's discovery lock was dropped by age alone.

## Decision

- Every one of these locks is the runtime process lock. Its owner is written and
  synced in a private temporary file, which is then linked to the lock's name in
  one step. The takeover guard is made the same way and can be replaced the same
  way. Where the file system has no hard links, the file is written in place, as
  before.
- A lock is replaced when its owner is a process of this computer that ended.
- An empty lock comes from an earlier version. It is replaced only with proof
  that no process has it open. That version keeps the file open from the moment
  it creates it, and nobody else can create it while it exists, so an empty lock
  that no process has open has no owner. The proof is `lsof` on macOS, `/proc`
  on Linux and an exclusive open on Windows. On macOS and Linux the answer must
  also list the checking process itself, so a tool that answers nothing proves
  nothing.
- The file must also have been untouched for 10 seconds. Age is never the proof;
  it covers processes the system does not show, such as another container on the
  same volume, which only leave the file empty for a moment.
- In any other case the lock stays. The buyer checks these locks before it
  starts and refuses with the message that names the file, instead of failing
  each question.

## Consequences

- A kill at any step no longer needs a person to delete a file.
- A lock left by a computer with another host name still needs one. A recreated
  container has a new host name.
- Linux does not show the open files of a process that hides them from its own
  user, such as a Node.js binary with file capabilities. The 10 seconds are the
  only protection there.
- Taking a lock costs one more temporary file and two directory changes.

## Alternatives considered

- Drop an empty lock once it is old. A suspended owner would lose its lock.
- Operating system locks (`flock`). Node.js does not offer them, and earlier
  versions would not honor them.
