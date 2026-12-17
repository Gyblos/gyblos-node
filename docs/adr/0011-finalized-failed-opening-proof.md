# ADR 0011: Prove an unfunded opening absent only from a finalized failed deposit

- Status: Accepted
- Date: 2026-12-16
- Owners: Gyblos maintainers

## Context

A buyer that sends a channel deposit can see one of three things: the deposit
landed and succeeded, it did not land, or it landed and failed. A failed landing
moved no funds. When the seller's fee payer cannot pay the rent of the channel
account, the chain records the transaction as failed with
`InsufficientFundsForRent` on account 0. The buyer then waited a few seconds on
the replay path, reported `PAYMENT_SESSION_OPENING_PENDING`, and kept the pool
entry in `openingPending` until the blockhash expired, although the failure was
already on chain.

## Decision

- The replay path observes the opening status for the same window as the
  acknowledged path, `maxOpeningConfirmMs`, instead of three quick checks.
- An unfunded opening is proven absent by a finalized failed transaction. The
  buyer finds it through its own finalized signatures since the blockhash slot,
  then matches the transaction message against the recorded deposit message.
  Confirmed, pending or unseen status proves nothing.
- A finalized failure from the fee payer's rent is reported as `FEE_PAYER_RENT`,
  a never-sent refusal that tells the user to choose another seller. Any other
  finalized failure is reported as absent.
- The proof is written under the absent checkpoint, so the pool entry is
  released through the existing release path.

## Consequences

- An unfunded opening that the buyer has not finalized keeps waiting; the
  question is not sent until the window closes or the proof is final.
- The proof needs one signatures query for the buyer per check, with a limit
  of 100. If the buyer has more finalized signatures since the blockhash slot
  than that, the failure cannot be proven from the first page and the opening
  waits for blockhash expiry as before.
- Older sellers are covered on the buyer side; no seller change is needed.
- Trust: the proof reads the signature index and the transaction from the
  buyer's own RPC endpoint, the same root the existing absence proof uses. The
  buyer compares the index row with the transaction that endpoint returns: the
  row is finalized and failed, the transaction's first signature equals the row
  signature, its message equals the recorded deposit message, and `meta.err` is
  set. These checks catch inconsistent or buggy responses. They do not catch an
  endpoint that lies, because that endpoint controls every field compared. If an
  endpoint lies, releasing the entry lets a new deposit proceed while the first
  channel, which may have succeeded, may stay open (see the residual risk
  below). The existing blockhash-expiry absence path reads the same endpoint and
  releases through the same path, so the decision below covers both.
- A buyer role stores one RPC URL (`rpcUrl` in role.json) when it is created:
  `GYBLOS_RPC_URL` if set then, otherwise the chain default (on mainnet,
  `https://api.mainnet-beta.solana.com`). Changing the variable later does not
  change an existing role.
- Maintainer decision, 2026-12-16: the buyer's configured RPC endpoint is the
  trust root for both paths, the failed-deposit proof and the blockhash-expiry
  absence. Release does not wait for a second endpoint.
- Residual risk accepted with this decision: an endpoint that gives a false
  answer can release the entry while the first deposit has landed. No buyer
  recovery path closes that first channel or recovers its deposit. A buyer
  renewal sends a close for the previous channel id; this decision does not rely
  on that close, because it was not verified. The seller may close it and refund
  the unspent deposit under its own rules, but this decision does not rely on
  that. The buyer's journal keeps the opening data. The blockhash-expiry path
  has the same limit. It is tracked in issue #1350 and must be fixed before the
  next release. The checks above still reject inconsistent answers.
- Spending limit: a deposit proven absent counts zero against the spending limit
  (`holdsNoDeposit`, `liveAtomic`). If the endpoint gives a false answer and the
  buyer has set a limit, the outlay can exceed that limit by each deposit
  wrongly proven absent. The blockhash-expiry path has the same effect.
- Copy: "no funds moved", "does not have enough SOL" and "not a problem with
  your wallet" are read from the configured RPC endpoint, so that copy is only
  as reliable as the endpoint.
