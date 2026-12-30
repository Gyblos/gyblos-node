# Recovery and reconciliation

Stop the buyer and keep its original home. Run `pnpm buyer:withdraw:paid` with
that home to recover reusable channels on the network of the buyer's role:
mainnet for a mainnet USDC buyer, devnet otherwise. The role's RPC must serve
that network (checked by its genesis hash). The buyer signs the recovery
transactions and pays their network fees. On mainnet the command first asks for
confirmation in an interactive terminal; `--yes` skips the question, and without
either it signs nothing (`PAID_WITHDRAW_NOT_CONFIRMED`). Exit code 2 means
another step is needed. Wait for the reported delay before invoking the command
again.

The desktop app lists and recovers only current generations, one channel at a
time; a retired generation is recovered by `gyblos buyer withdraw`; see
[The local buyer](desktop.md#the-local-buyer).

## Reusable batch recovery

`pnpm buyer:withdraw:paid` recovers the batch catalog and each current or
retired generation of its channels, including a single channel created before
the catalog existed. Retired generations are the earlier channels archived by
renewal. Recovery writes one JSON line per recovered generation, so one seller
journal can produce both a retired-generation line and its replacement's line.
The command takes the buyer's runtime lock, then the catalog lock, then one
channel lock. A running buyer is refused. Recovery signs control transactions
and spends buyer fees.

A failed run names the boundary that stopped it, followed by the payment-session
code: `PAID_WITHDRAW_JOURNAL` for the local payment journal,
`PAID_WITHDRAW_OPENING` for original-opening verification,
`PAID_WITHDRAW_OBSERVATION` for finalized chain evidence and
`PAID_WITHDRAW_SIGNING` for a withdrawal that could not be signed or sent. Each
channel's JSON line reports the same boundary in `failurePhase`, and the run
writes a content-free record to the buyer diagnostics log (see
[diagnostics](diagnostics.md)).

Opening checkpoints retain the exact SDK message before each payer signature,
then its verified signature. Restarting reuses the original salt, blockhash,
channel and zero voucher; it does not create a replacement deposit. Control
checkpoints retain the unsigned message before signing and the complete signed
transaction before sending. Lost replies are resolved against finalized
signature status and bound channel state. If the original signed transaction has
not landed and remains valid, recovery can resend **only those same saved
bytes**. It cannot sign a different live attempt. An interrupted unsigned intent
may be replaced only after its original blockhash has expired (about 90 s) in a
finalized view that never moves backward, or after its close is independently
proven complete.

The buyer can request closure without the seller. Further invocations wait for
the program's grace period, then seal and distribute to the original payer,
seller and treasury accounts. No channel, recipient or split comes from a seller
reply or a modified checkpoint. A confirmed control operation alone does not
release the deposit reservation. Recovery reads the close and its amounts from
the final channel account, or from the distribution once the program deleted it
([ADR 0085](adr/0085-channel-close-from-account-state.md)), and checks the
charge against the buyer's cumulative authorization. The refund can be larger
when the payer raised the deposit after opening
([ADR 0065](adr/0065-recharge-an-open-channel.md)), and unknown when nothing on
chain shows it any more. Only then does it persist `closed`, clear uncertainty
and credit the verified refund in the catalog. For an interrupted request, the
background job can start this process ten minutes after expiry if the request
matches the journal and the seller has no live lease. The buyer pays network
fees in SOL and the seller retains its grace period. For a retired generation,
the [committed amount](payment-sessions.md#multiple-sellers) counts against the
continue limit and the signed watermark stays recorded until that proof; the
proven settled charge then replaces the watermark in the catalog and the retired
deposit stops counting. A seller close is reconciled without sending another
buyer transaction. When that close is on chain but not final, recovery marks the
channel as closing and waits for finality; the background job returns instead
and looks again after `settledRecheckSeconds`. After recovery closes a current
channel, its seller can have a new one. Finalized evidence outside the normal
settle/distribute shape stays unrecovered with `PAYMENT_SESSION_UNVERIFIED` at
the observation boundary. Missing evidence keeps the channel blocked. While the
channel is open, an unanswered request is released only after the seller's
snapshot shows the channel open with the buyer's total, so the seller has
charged nothing the buyer does not know about. If the seller still holds that
request, the buyer closes the channel with the total both agree on instead of
waiting. A failed attempt to reconnect to an unreachable seller reports
`PAYMENT_SESSION_STATUS_UNKNOWN`. Expiry recovery skips reconnection for a
matching interrupted request. Its default block is `PAYMENT_SESSION_UNVERIFIED`
until settlement is verified. A crash between settling a retired generation and
crediting it in the catalog leaves that seller blocked until
`gyblos buyer withdraw` runs again.

Local journals and the catalog are hints, not prerequisites. When the catalog or
a channel journal refuses to open — rejected by local validation or unreadable
on disk — recovery falls back to every readable journal hint — the original
single-channel journal and each pooled `batch-channels/<nodeId>` journal — and
reconciles each against finalized chain state exactly as above. A channel
already settled on-chain is reconciled from the independently observed
settlement, never from a catalog row's claim. The catalog open is then retried
once so verified refunds are credited and stale rows cleared. A journal that
stays unreadable reports a per-channel failure without blocking the rest, and a
catalog that still refuses returns each channel's own result plus a distinct
catalog-level failure and a local diagnostic record; when no journal hint
reconciled a channel or named its own failure, the catalog refusal propagates
instead. Channel discovery from the wallet alone (a home that lost every
journal) is not part of recovery.

The catalog keeps at most 16 rows. A row whose channel is closed with its refund
credited, or whose opening never funded a deposit, can be freed for another
seller ([details](payment-sessions.md#multiple-sellers)). Its journal stays
under `batch-channels/<nodeId>`, unchanged and outside the catalog. It holds
nothing to recover, so withdrawal reads it only as a fallback hint, and the
buyer adds its row back when that seller returns.

### An expired opening that never created a channel

The command can also resolve an original opening that never reached the chain.
It reconstructs the original SDK message without wallet authority and compares
it to the retained deposit or exact pre-sign checkpoint. Saved payer signatures
are verified when present. Hints alone, quote expiry and account absence are
insufficient.

Resolution requires a finalized height strictly beyond the recorded lifetime, an
independently invalid original blockhash, complete retained history covering the
opening slot, no successful channel history and a null channel account. History
and account reads must be at least as recent as the finalized blockhash-expiry
observation. Malformed, stale, pruned, unavailable or ambiguous evidence keeps
the reservation blocked. Any successful unknown transaction is conservatively
treated as unresolved.

The result is `notCreated: true`, with no transaction or settlement. It does
**not** report a refund: no deposit moved. A validated terminal marker preserves
the original signing evidence in the existing private store before the catalog
clears uncertainty. The pool releases only that unfunded reservation and keeps
`refundedAtomic` at zero. Repeating recovery is idempotent; other sellers'
deposits and consumed amounts remain committed. The common buyer startup guard
recognizes this terminal outcome, and the original slot cannot reopen.

The [reconciliation job](channel-reconcile.md) checks openings with no request
at startup, on a timer and before releasing idle deposits. When the chain proves
that the original deposit landed, it records the channel as open, so the next
question can use it without a restart or a second deposit. It can also prove
that the seller returned that deposit in full. A later escrow increase or a
failed receipt read prevents a new settlement write.

The buyer's eligibility check runs the absence proof, without the command, for a
sent opening that is still pending, or whose absence is already recorded but not
yet released. The proof needs the finalized blockhash expiry, so the reservation
stays blocked until then. A proven absence releases only that reservation,
through the pool the buyer process already holds.

It also runs that proof for an open channel that was never used and has no
request, when its check on chain ends as unknown. An earlier version could leave
such a record without marking the opening as pending. A channel whose deposit is
on chain is not touched.

A question can also stop, or the buyer can end, while the opening is still being
prepared or signed. The buyer hands an opening to the seller only after storing
it in the journal, in the same write that marks it as sent. A journal without
that stored opening proves that no deposit left the wallet, so the pool frees
the reservation and the next question prepares a new opening.

Earlier versions stored the opening first and the mark later, so a buyer that
ended in between left an opening without a mark. When the pool opens and still
holds the interrupted request of such an opening, it adds the mark, and the
reconciliation job then checks the opening on chain. A preparation that never
stored an opening and whose terms expired is replaced by the next question to
that seller.

If the buyer ended while a deposit was on its way, or before the first question
on that channel was written, the journal shows that no request was ever sent.
The reconciliation job frees such a request at the next start, and so does the
next question; the funded channel is kept and used. The seller's check also
frees it once the chain proves the deposit landed. Each paid question also marks
the channel before it contacts the seller, and writing the request to the
journal removes that mark. On a channel that already paid for an answer, the
mark is the proof that the last question was never sent, and the next question
frees it. If the buyer ended after the pool recorded a question and before the
channel was marked, the channel's journal holds neither: that question was never
sent either, and it is freed the same way. A request written to the journal
stays until its seller or the chain proves its outcome; if neither does,
`gyblos buyer withdraw` closes the channel and returns the unspent deposit.
Meanwhile only that seller is blocked. A refused release is retried on the next
check. Requests owned by a live local request, and sellers that are retired in
this process, are not probed, so this check leaves a pending opening of such a
seller unchanged. While a seller has a key reservation under review, this check
does not probe that seller's opening: the key state is read again before each
probe and before the eligibility result, so a review that starts during a check
stops the next probe of that seller. If this process still holds the opening's
journal open, its own session runs the same status check on that journal and
closes it only after a proven absence, then the probe runs again. All probes of
one check share one budget of five seconds, so a slow RPC cannot hold a spend
decision longer. Any uncertain result keeps that seller blocked. The check never
signs or broadcasts a transaction; it writes the absence checkpoint to the
buyer's journal before it releases, or records a deposit that finalized history
proves landed.

A buyer that starts again while its deposit is on its way can ask every seller.
A question to the seller being opened, or a new preparation of it, waits up to
two minutes for finalized evidence of that deposit and then uses its channel.
When the price quote expires during that wait, the buyer asks the same seller
for a new one, and an API key's reserved amount is freed first.

No prompt is replayed and no replacement channel is opened. Automatic
same-seller channel rotation, protection against an older home backup and a new
top-up are not part of recovery. Older binaries do not recognize the terminal
marker and keep blocking.

## Left-over lock files

A lock file names the process that holds it, and it appears under its name only
once that owner is written, so a process killed at any moment never leaves one
without an owner. The next buyer or seller on the same computer replaces a lock
whose process ended. A physical Mac recognizes its own locks after its network
name changes, and replaces one from before a restart even if its process number
is in use again. A lock copied or restored from another physical Mac stays, even
if both have the same name. On a file system without hard links the file is
written in place, so a kill at that instant can still leave an empty one; the
rules below apply to it.

Versions up to 0.1.0-beta.19 could leave an empty lock file. An empty one is
replaced only when all of this holds:

- it is a private file of this account, and nothing has touched it for 10
  seconds;
- the system confirms that no process on this computer has it open (`lsof` on
  macOS, `/proc` on Linux, an exclusive open on Windows).

Otherwise the lock stays and the command is refused: its owner is alive or on
another computer, its content is not an owner, or the system gave no clear
answer. `gyblos buyer` then names the file when it starts. Stop every buyer or
seller that uses the home and try again. Ask before you delete a lock in the
`payments` folder.

A container that starts again in less than 10 seconds after it took a lock can
be refused once: on Linux, the process of an earlier container is judged only
after its lock has been untouched for 10 seconds. Start it again.

A kill can also leave a `.tmp` or `.next` file beside a lock. It blocks nothing,
and the next process that replaces the lock removes the `.next` ones. It can
leave a `.takeover` file too, which follows the same rules as a lock: it blocks
only while its owner may be alive or cannot be judged, for example under another
host name.

Setup makes key files the same way. If an earlier version left an empty key
file, run setup again: it replaces the file under the same two conditions, and
never one that has any content. It holds `key-repair.lock` while it does so.

## A channel journal left with two names

A stop at the instant a channel journal is created can leave it with two names:
its own and that of its temporary file. The next buyer or seller that opens the
payment records and holds their lock removes only the temporary name and goes
on. Nothing was sent for that channel yet. A journal with any other second name,
or with three, is refused as `PAYMENT_SESSION_UNAVAILABLE` and nothing is
removed. Commands that only read, such as `gyblos buyer channels`, change
nothing and show the channel as `opening`.

The file `api-token` in the buyer home can be left the same way. The next buyer
that starts removes the temporary name while it holds `buyer-runtime.lock`, and
keeps the same token.

So can `config.toml`, and the next buyer that starts repairs it too, with every
setting unchanged. It takes `init.lock` for that, and refuses to start as before
while another process holds that lock. Until a buyer starts, commands that only
read the settings report them as missing or invalid.

## Offline abrupt-exit acceptance

The batch crash suite tests reusable-channel recovery offline (see
[tests/README.md](../tests/README.md)). It runs the batch buyer, journal,
withdrawal and reconciliation modules in a child process, kills it at
checkpoints before dispatch, in flight and after inclusion, then reopens the
same home without deleting a journal or lock. A parent process holds the
payment-channel program in LiteSVM and the synthetic wallet keys; an accepted
send can land after the child dies.

What these tests don't prove:

- The node's devnet startup, a deployed binary, network finality or public RPC
  behavior. The suites use the SDK's testnet identifier and contact no network;
  simulated inclusion counts as finalized.
- Power loss. Process death is not drive power loss, and fsync does not provide
  `F_FULLFSYNC` on macOS.
- Rollback protection. Restoring an old home or journal can erase later
  checkpoints.
