# ADR 0011: Prove an unfunded opening absent from a finalized failed deposit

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

- An unfunded opening that the buyer has not finalized keeps waiting. The user
  message is not sent during the wait, and if the window closes without a final
  proof the request is refused as pending and the message is still not sent.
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
  answer can release the entry while the first deposit has landed. Once a new
  channel has archived that released entry, the next `gyblos buyer withdraw`
  that reads an honest endpoint finds the finalized channel account, checks it
  against the journal's opening, and starts the recovery through the existing
  retired path, whether the send was acknowledged as pending or its reply was
  lost. The first run starts the close; the unspent deposit is refunded by a
  later run, after the withdrawal delay, and the close can take more than one
  run. Until that recovery runs, the deposit counts zero against the spending
  limit (`holdsNoDeposit`, `liveAtomic`), so the outlay can exceed a limit the
  buyer set, by each deposit wrongly proven absent. Two cases are not covered.
  If the journal has no opening and the account exists, recovery records a
  failure for that generation and changes no journal content, and getting the
  deposit back may depend on the seller closing the channel. If an endpoint
  falsely claims a channel exists and its account data matches the journal's
  opening, the entry is retired without an absence proof; a later honest run
  cannot store a new absence proof for it, because a retired generation cannot
  carry one and that write is refused, so the entry stays retired and counted as
  locked. The channel does not exist on chain in that case, so no deposit moves;
  a failed withdrawal attempt could cost the network fee. The blockhash-expiry
  path has the same limits. A released entry that is still the current channel
  is not recovered by the archived-absence recovery, which reads its account
  only after a new channel replaces the entry. While the entry is still current,
  the buyer's own opening check reads the account. A present account there does
  not clear the absence proof, so the entry keeps counting zero, and the channel
  can keep being used. Issue #1350 covers the recovery above; these cases are
  not covered by it. After recovering that deposit, the buyer cannot renew with
  that seller from a signed current channel: the retired generation stays in the
  journal, and a same-seller renewal is refused with LIMIT unless that seller's
  current channel is unsigned or carries an absence proof. Issue #1352 tracks
  this. The retired rule does not block another seller. For that seller, paid
  routing keeps using its current channel while the remaining deposit covers the
  request. Once it does not, routing reports the seller CLOSED
  (`selectedChannel` in `packages/buyer/src/channel-eligibility.ts`, pinned by
  the renewal test). Reach: `gyblos buyer withdraw` reaches an archived channel,
  because it runs this recovery for every pool entry. The desktop app does not
  reach one: it lists and recovers only each seller's current channel. The
  checks above still reject inconsistent answers.
- Copy: "no funds moved", "does not have enough SOL" and "not a problem with
  your wallet" are read from the configured RPC endpoint, so that copy is only
  as reliable as the endpoint.
