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

The keys of a new buyer or seller had the same shape: a kill while setup wrote
one left an empty key file, and setup never replaces a key, so it failed every
time after that.

Replacing a dead lock was also not safe between more than two processes. It was
renamed away under a second lock, the takeover guard, and the guard itself could
be replaced after a crash. A slow process could then remove a lock that another
one had just taken.

## Decision

The payment, runtime, identity, public sequence, receipt and discovery locks are
all the runtime process lock, which appears only with its owner written.

- **Creation.** The owner is written and synced in a private temporary file,
  which is then linked to the lock's name in one step. Where the file system has
  no hard links, the file is written in place, as before.
- **One successor.** A dead lock is never removed. A process that wants it
  creates a claim, `<lock>.<digest>.next`, where the digest names that exact
  dead file and its content. Only one process can create it. It then checks that
  the dead lock is still there and renames the claim over it. If a claimant
  dies, its claim is a dead lock too and has one successor of its own. A file is
  judged dead only if it is the same before and after the check, so a claim that
  was withdrawn or was still being written has no successor. The new holder
  removes the claims left behind.
- **Earlier versions** take over under the guard, so the claimant also holds the
  guard, `<lock>.takeover`, while it checks and renames. A guard that is there
  already stays: it blocks while its owner may be alive, and a dead one keeps
  earlier versions out until the new holder removes it.
- **Dead** means that its owner is a process of this computer that ended. The
  computer is known by its host name. A Mac can change that name with the
  network, and two Macs can have the same one, so on a physical Mac the owner
  also records a digest of the hardware identifier and the boot session. When
  the lock and this Mac both have an identifier, it decides alone: the same one
  is this computer under any name, and a different one is another computer even
  under the same name. An owner of this computer from an earlier boot ended,
  even if its process number is in use again. If either identifier is missing,
  because it could not be read or an earlier version made the lock, the name
  alone decides, as before. Linux and Windows do not use the identifier, because
  containers of one image can share it, and a virtual Mac does not either,
  because copies of it can share it: there the name always decides. On Linux the
  owner also records its process namespace: a process number from another
  namespace says nothing until the file has been untouched for 10 seconds.
- **Empty** locks come from an earlier version. One is replaced only with proof
  that no process has it open. That version keeps the file open while it works
  under the lock, and nobody else can create it while it exists, so an empty
  lock that no process has open protects no work. There is one short exception
  on release: the seller's earlier version closes its public sequence lock just
  before it removes it. If that seller is suspended at that point for 10 seconds
  or more while a new version starts on the same home, the new seller can stop
  with `PUBLIC_SEQUENCE_UNAVAILABLE`. No sequence number is used twice. The
  proof is `lsof` on macOS, `/proc` on Linux and an exclusive open on Windows.
  On macOS and Linux the answer must also list the checking process itself, so a
  tool that answers nothing proves nothing. On Windows the check opens the file
  itself, with no other program and so no time limit, and while it holds the
  file a second open must fail as busy: if exclusive opens stopped working, that
  would prove nothing either. The file must also have been untouched for 10
  seconds. Age is never the proof; it covers processes the system does not show,
  such as another container on the same volume, which only leave the file empty
  for a moment.
- **In any other case the lock stays.** The buyer checks the identity and
  discovery locks before it starts and refuses, instead of failing each
  question. The command line names the file; the desktop app shows its general
  message. Closing or recovering a channel does not use those two locks and is
  not stopped by them.
- **Keys.** Setup writes a new key aside and links it to its name in one step,
  so a key file is complete or absent. It takes no lock for that: setups running
  at once use the key that got the name first, and a lock left by a container
  that no longer exists would block every later setup. An empty key file is
  replaced with the same proof as an empty lock, under `key-repair.lock`: only
  that rare repair can meet a lock from a lost container. Setup reaches a key
  only while `role.json` does not record it, so no address was ever shown for
  it. A key file with any content is never replaced.

## Consequences

- A kill at any step no longer needs a person to delete a file.
- A lock left under another host name still needs one, except on the same
  physical Mac. So does a lock that came to a physical Mac in a folder copied or
  restored from another one, also if both have the same name. So does one that
  an earlier version left on a Mac that then changed its name, because it does
  not say which computer made it. A recreated container has a new host name,
  unless it shares the network of another one.
- One folder shared by two computers is safe only between physical Macs that
  both run this version and can read their identifier. In any other case two
  computers with the same host name can take the lock of each other, the payment
  lock included: Linux, Windows, a virtual Mac, an identifier that could not be
  read, or an earlier version that made the lock or runs on the other computer.
  An empty lock says nothing about its computer, and the proof that no process
  has it open covers this one only, so a process of an earlier version that is
  suspended on another computer for 10 seconds or more can lose it.
- Linux does not show the open files of a process that hides them from its own
  user, such as a Node.js binary with file capabilities. Treating that as doubt
  would refuse every empty lock on common desktops, where such a process always
  runs. The 10 seconds are the only protection there.
- Taking a lock writes the owner to disk, one more temporary file and two
  directory changes. On a loaded development Mac it went from about 1 ms to
  about 15 ms, and a whole identity check from about 16 ms to about 26 ms.
- A kill can leave a `.tmp` or `.next` file beside a lock or a key. It blocks
  nothing.

## Alternatives considered

- Drop an empty lock once it is old. A suspended owner would lose its lock.
- Ask PowerShell for the exclusive open on Windows, as the first version did.
  Starting it usually took less than 5 seconds in CI, but twice in a row it
  passed the 10-second limit, and the dead lock stayed. No limit is known to be
  enough.
- Keep the takeover guard as the only protection and make it replaceable. The
  guard needs a guard of its own; tests that interleave three processes at each
  file operation found two holders.
- Operating system locks (`flock`). Node.js does not offer them, and earlier
  versions would not honor them.
