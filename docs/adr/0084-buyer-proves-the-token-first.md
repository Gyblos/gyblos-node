# ADR 0084: The buyer proves that it knows the token before a command sends it

- Status: Accepted
- Date: 2026-12-23
- Owners: Gyblos maintainers

## Context

A command that reads something from the running buyer sends it the operator
token on port 4031. The token pays without a key's limit, so the command must
know that it is talking to the buyer before it sends it.

## Decision

- The command first sends a random challenge and no token. The buyer answers
  with an HMAC-SHA256 of the challenge and of the port the connection arrived
  at, keyed with the token. The command sends the token only when that answer is
  right for the port it asked.
- The port is part of the proof because the same token may serve a buyer on
  another port, which another program could ask in its place.
- `@gyblos/buyer/buyer-proof` holds both sides. Every command that sends the
  token to a buyer it did not start uses it.
- The desktop app starts its own buyer and gets the token from that process, so
  it needs no proof. Its buyer keeps the port until the app has forgotten the
  connection: the buyer agrees to stop, the app disconnects and answers, and
  only then does the buyer close the port.

## Consequences

- A buyer from before this change does not prove anything, so a newer command
  treats it as a buyer that is not running, until it is restarted.
- An older command works as before with a newer buyer.

## Alternatives considered

- Checking the lock of the buyer home. The lock says that a buyer runs, not on
  which port it listens.
- Finding the owner of the port. It needs a different tool on each system.
