# Known limitations

Gyblos Node is experimental and not audited. It has run on Solana mainnet since
2026-12-09, with open seller registration, and mainnet is the default;
`gyblos buyer` and the desktop app can be set up for mainnet, their default, or
for devnet, the optional test network. Each payment channel opens with 1 USDC.
For safety, 1 USDC is also the maximum for now; the buyer can lower it to 0.01
USDC. Choosing a higher amount is planned. This page lists what it does **not**
do or has not proven. Use isolated, generated keys only; never import existing
mainnet keys.

Each bullet states one limit and its effect. The linked page owns the details.

## Validation status

- Paid execution has settled on devnet only in controlled runs. Those runs don't
  establish paid behavior on every later revision, in production or at load. The
  published lab evidence is listed in [lab/README.md](../lab/README.md).
- Docker NAT-direct connections did not pass the lab check. A relay session with
  inbound UDP blocked did complete paid calls. Hotspot/CGNAT, wider NAT coverage
  and a direct-to-relay switch during a session are untested.
- MPP, mobile apps, reputation, penalties and decentralized seller discovery are
  not implemented.

## Payments and recovery

Behavior and recovery steps are in [payments.md](payments.md) and
[recovery.md](recovery.md).

For seller fees and channel closure, see
[Payment sessions](payment-sessions.md).

**Protocol fee**

- Active payment channels make the Gyblos fee approximate: the fixed integer
  split cannot represent exact seller-net 4% collection. That ratio difference
  goes to the seller, while flooring can leave at most one atom of rounding dust
  in the payment program's own treasury. The proposed migration is in
  [ADR 0009](adr/0009-exact-protocol-fee.md).

**Uncertain outcomes**

- A timeout, a 503 or a missing history entry doesn't prove that no payment
  happened. An uncertain payment blocks new questions to its seller until
  reconciled, and its deposit stays committed. There is no automatic retry or
  provider switch after settlement was attempted.
- A buyer can be charged and still not receive the answer, for example after a
  disconnect. A seller that is busy when the buyer signs does not cause it: the
  buyer delivers every complete answer that it checked and signed. In an answer
  charged in parts, the text of a sealed last part comes only after its payment,
  so a busy seller can still leave that part out.
- A new buyer hands its deposit to a busy seller until the quote ends, about 30
  seconds. An updated seller takes it at once, or after the opening of another
  new buyer. With an earlier one that stays busy for longer, that question waits
  up to two more minutes and is not sent; the next ones do not wait.
- A buyer whose clock runs about 20 seconds ahead of its seller can't open a
  channel, because a deposit is signed only with 10 seconds of the quote left.
  The question is refused as never sent and no money moves.
- A lost reply to a closure or refund send keeps the signed transaction's
  signature and reports it unconfirmed. Finalized reconciliation is still
  required, and a missing account is not proof of a refund.
- When a seller is gone, its channel stays open until the buyer closes it or it
  ends. From ten minutes after it ends, a running paid buyer (the desktop app or
  `gyblos buyer start`) closes its current channel by itself. It signs with the
  buyer wallet, which pays the fees in SOL. Once the grace period is over, it
  returns what the seller did not claim; if it was stopped, it does so when it
  next starts. With the command-line buyer, a channel with an uncertain payment,
  one that was replaced, or one that its seller settled early can still need
  `gyblos buyer withdraw` (on devnet or mainnet). That command needs the buyer
  stopped, closes every open channel, even before it ends, and must run again
  after the wait it prints. To close one other channel early, use
  `gyblos buyer channels close`. See [recovery.md](recovery.md).

**Local state**

- Recovery covers same-host process crashes. It doesn't cover power loss, other
  PID namespaces or a restored older backup; restoring an old journal can lose
  later checkpoints.
- Lock checks are cooperative and local: no defense against a hostile process of
  the same user, and no multi-host lock. An interrupted `recovery.lock` needs
  manual investigation.
- A full or read-only disk can lose a call row; the earlier journal then still
  blocks new payments to that seller.

**Test scope**

- Closing and expiry regressions run the real installed SDK against synthetic
  accounts and RPC replies. Native channel tests run the source-built program in
  LiteSVM with a synthetic mint. Neither establishes equivalence with the
  deployed program or a live run of the current code.

## Payment sessions

[payment-sessions.md](payment-sessions.md) owns session behavior.

- A priced seller accepts authenticated buyers up to its configured capacity of
  1–16 unfinished sessions. Verified closed journals remain available after
  leaving the active index. A full seller makes room by closing channels that
  had no use for 10 minutes; otherwise a new buyer gets the busy answer
  ([ADR 0088](adr/0088-full-seller-closes-a-quiet-channel.md)).
- Windows validates access to payment folders, locks and journals using ACLs.
- A buyer's catalog holds at most 16 seller rows, and at most `max_channels` (5
  by default) channels are open at once. A row whose channel is closed and
  returned, or never funded, is freed when a new seller needs one. Each channel
  runs one request at a time.
- Only `when_exhausted = "continue"` with `automatic` on recharges an open
  channel, up to 5 USDC and 16 recharges in its life
  ([details](payment-sessions.md#recharging-an-open-channel)). A deposit raised
  by other means is closed, recovered and withdrawn at its real total and adds
  nothing to what the channel can spend. A buyer can replace a verified closed,
  expired or exhausted channel for the same seller within its continue limit,
  which counts live channels only. Seller fallback is bounded: a possible paid
  dispatch that is not proven at zero, or an uncertain authorization, stops it.
  See [renewal](payment-sessions.md#renewal-and-spending-authority) and
  [buyer routing](payment-sessions.md#buyer-routing).
- A channel that its seller settled early is retired, not reused
  ([details](payment-sessions.md#a-seller-that-settles-a-channel-early)). A
  pinned seller that refuses a new channel stays refused until it closes the old
  one, and with several channels its seller can't be used again. A seller that
  settled early isn't used again once the buyer has moved on, or once its one
  replacement channel also settles early, including after a restart. Each such
  seller can lock at most two deposits, within the journal's 32-generation limit
  and the wallet balance. Buyer withdrawal recovers a retired generation whether
  or not its seller closes it, but until final settlement is independently
  verified its signed usage stays counted as spent. The desktop app still lists
  and recovers only current generations, so a retired generation is recovered by
  `gyblos buyer withdraw`. Proving partial settlements so the same channel can
  be reused is not supported.
- A side that did not send a channel's close reads its amounts from the channel
  account. The program deletes that account when it closes a channel more than
  about ten minutes old, and the side then looks for the close in the channel's
  history, from the newest transaction back, a bounded part per check. Later
  transactions that name the channel delay it. When the history ends without
  showing it, or can't be read, for about ten minutes, the channel is recorded
  as closed with an unknown refund. The buyer then counts everything it signed
  as spent, and the seller records no charge
  ([ADR 0085](adr/0085-channel-close-from-account-state.md)). The money has
  already moved on chain. While the account is still there, its charge is exact,
  but the buyer records the refund only from the transaction that paid it. When
  the network answers without showing it for about twenty seconds, or its reads
  keep failing for about ten minutes, the buyer records an unknown refund for
  good, even if the network shows the transaction later.
- A seller that let the withdrawal grace period pass without collecting records
  what the account settled, which is less than the signed total, and frees the
  channel's place. When the buyer had no token account at that moment, the
  program sends the refund to its own treasury. The buyer records it as not
  returned when the closing transaction proves that, and as unknown otherwise.
  The seller records it as unknown. A buyer that returns to a channel recreates
  a missing account when it has SOL.
- With block checkpoints the buyer pays the final block before it arrives. If
  the revealed block fails verification, or the connection breaks first, that
  block stays paid within the request's ceiling. After the seller accepts the
  signature, a failed or missing reveal stops the buyer choosing that seller for
  the rest of its runtime. The final block may claim only a bounded increase
  over certified output, so a response whose uncertified tail exceeds that bound
  fails unpaid.
- The Qwen3.6 and DeepSeek V4.1 recounts refuse a message that contains one of
  the model's control markers, such as `<think>` or `</think>`, for Qwen3.6 also
  `<tool_call>` or `<tool_response>`, and for DeepSeek also `<image>` or
  `<tool_result>`. This includes earlier answers, tool definitions, call
  arguments and tool results, so an answer or a file read by a tool that quotes
  one blocks the next question there.
- Buyers up to 0.1.0-beta.19 refuse to count a Qwen3 tool call that holds
  ordinary text between `<|` and `|>`, such as F# pipes, while newer sellers
  accept it. Such an answer is not charged, but it leaves that seller's channel
  in doubt until it is reconciled. Updating the buyer avoids it.
- The Qwen4 recount accepts control markers in any text and counts them as
  ordinary text, as the model's reference encoder does. A server that uses the
  model's compatibility tokenizer instead can count such text differently, and
  can read the markers in it as real turn boundaries.
- The Qwen3.6 recount writes tool calls as the model's chat template does, and
  the Qwen4 and DeepSeek V4.1 recounts as their reference encoders do. A server
  that renders tools in another way, or keeps the offered tools under tool
  choice `none`, can use more or fewer tokens than are billed. An answer whose
  tool call has JSON nested deeper than 128 levels, or outside Qwen4 a control
  marker in its arguments, fails. A paid channel is not charged for it, though
  it counts toward the buyer's unpaid budget once text was sent; welcome credit
  is charged for the text already streamed, as for any cut answer.
- The Qwen3.6, Qwen4 and DeepSeek V4.1 tokenizers have no certified output
  boundaries, so their recounted answers use whole-response execution even when
  they offer no tools. The pinned recount is a metering compatibility boundary:
  mixed-version buyer and seller software rejects the quote rather than changing
  metering modes, so both sides need the release that pins it.
- A recounted paid request that offers callable tools uses whole-response
  execution because tool output cannot be certified in blocks. The seller spends
  the generation before any approval, and a disconnecting or malicious buyer can
  leave that answer unpaid. The
  [per-buyer budget](payment-sessions.md#long-requests) limits this; one
  execution can still run up to its deadline before it counts. At any length,
  the seller does not start that buyer's next request on the channel while the
  answer awaits approval.
- A seller offline through the whole forced-close grace can lose signed earnings
  it never claimed.
- There is no rollback defense for a restored journal, and no validation on a
  live network or against the deployed program.

## Receipts and data upload

[receipts.md](receipts.md) owns the receipt lifecycle.

- Release builds upload signed receipts to their network's collector,
  `https://collector.gyblos.com/v1` on devnet or
  `https://collector-mainnet.gyblos.com/v1` on mainnet, with no setting to turn
  it off. Telemetry observations are uploaded too, unless
  `GYBLOS_OBSERVATIONS=off`.
- Free requests and payment sessions can produce signed usage receipts.
- A receipt signature attests its signer's claim, not true usage. "Agreed" means
  two node keys agreed; node keys are free, so it doesn't show two independent
  parties. The collector's authorized usage therefore counts a paid receipt's
  amount only when it names a Gyblos channel the chain index holds, with the
  same payer and mint, within the channel's deposit.
- At 16,384 pending receipts or 64 MiB, new receipts fail with
  `RECEIPT_STORAGE_FULL` until uploads free space.

## Inference and verification

- Token recounts **detect** an overcharge within the ceiling after settlement.
  They don't prevent, refund or penalize it.
- Model pins check local artifacts only. The buyer can't verify the remote
  seller's model or the correctness of an answer.
- Only the pinned Qwen3 0.6B engine is validated end to end. Any model can be
  priced, but only the Qwen3 family, which shares one pinned public tokenizer,
  `qwen3.6-35b-a3b`, `qwen4-35b-a3b` and `deepseek-v4.1-flash-1214`, which have
  their own pinned tokenizers, are recounted. Other models bill the provider's
  declared usage, which the buyer bounds by bytes and does not verify per
  seller. Declared input may not exceed the UTF-8 bytes of the prompt and tool
  definitions plus 64 tokens per message. A larger count is refused and not
  paid, and paid requests stop routing to that seller for an hour. Within that
  ceiling, the declared input is checked against the text that was sent: the
  most tokens the conversation and its tools can credibly hold, plus a margin
  for the chat template. The Gyblos seller cuts its own declared input to the
  lower of both, so an honest seller whose provider adds more than that is
  billed at the limit. Declared input above it is still paid, up to the byte
  ceiling. Declared output above the most tokens the answer can credibly hold
  (counted by kind of text,
  [ADR 0061](adr/0061-count-tokens-by-kind-of-text.md), plus 64 tokens per
  answer and per tool call) is still paid, up to the answer's byte bound (the
  UTF-8 bytes of its text, streamed reasoning and tool calls, plus 64 tokens for
  the answer and for each tool call), the request's `maxTokens` and `maxAtomic`.
  In both cases the buyer then prefers another seller at the same reasoning
  level or a closer one, unless the person picked that one or `on_busy` is not
  `reroute`. A small excess in the input goes no further than that. The third
  larger one in 24 hours stops the seller for paid requests for an hour, and
  each one after that, while three remain within 24 hours, for another hour
  ([ADR 0062](adr/0062-stop-an-overbilling-seller-for-an-hour.md)). The count is
  recorded when it is seen, before the buyer approves the bill, so a bill that
  then fails approval still counts. Its free offers stay available. The buyer
  remembers up to sixteen overbilled sellers, and separately up to sixteen
  undelivered ones, in memory. Each list releases its oldest first, and both are
  forgotten when the buyer restarts. Saving Paid models in Billing also restarts
  it. The stop follows the seller's node id, so a seller that serves under a new
  node id is not stopped, and one operator with many identities can keep
  receiving overbilled responses. A person is told that the only seller is
  paused, and for how long, only while a channel with it is open, can pay for
  the question and lasts longer than the stop. Without one the buyer has not
  checked that the wallet can open another, so the text is that no seller is
  available. A request that passed the stop check before the seller was marked
  may still open a channel with it. A stop that lands while a request waits on a
  busy seller fails that request with a routing error; moving it instead is a
  follow-up. A stop marked after the seller was picked and before its quote is
  checked fails that request as unavailable. A stop marked during the quote
  check or the channel check moves that request to another seller that passes
  the same checks, or fails it as unavailable when none does. A request pinned
  to one seller without pinned fallback fails instead. A stop marked after the
  channel check does not stop that request, which may still be sent to the
  seller; it applies to later requests.
- Declared output and input within their bounds are not verified per seller, and
  padding is not detected. A seller can fill its delivered text or reasoning
  with bytes, even when the client hides the reasoning, which raises its
  credible count and its output bound together, so it can bill up to the
  request's maximum on every answer. Without padding, an output count up to the
  credible one is accepted, so a declared seller can bill about twice an honest
  count on every answer in prose or code, about 1.2 to 1.6 times in tables of
  numbers, SVG, hexadecimal and base64, and about 2.5 to 3.2 times in languages
  that tokenizers split very differently, such as Hindi, Greek, Vietnamese,
  Hebrew, Russian, Arabic, Ukrainian and Thai. One answer can go above these
  averages. The stop does not bound either case. Exact per-seller verification
  and exact tokenizers per model are the fixes, both tracked as follow-ups.
  Until they ship, each answer is capped by the request's maximum and the
  channel deposit, and the buyer's signed limit caps the total spend.
- A seller leaves out of its bill the tokens its engine counts beyond the
  delivered text (reasoning it does not send, for example): the ones reported as
  reasoning, and any above the credible count. When the provider does not report
  them, hidden tokens below the credible count are still billed. A seller on an
  earlier release bills them all: that bill is still paid, but three such
  answers above the credible count in 24 hours stop the seller for an hour. An
  answer of 64 tokens or less cannot be flagged for its output, so a seller that
  overbills only short answers is not stopped. Each tool call adds 64 tokens to
  both the output bound and the credible count, and a turn may carry up to 32
  calls. A seller that declares many calls on a short answer raises its bill
  without being flagged, the same way as padding.
- Streaming acceptance runs synthetic engines over native loopback. It doesn't
  establish real-model or production streaming performance.
- The seller's memory reserve is an admission policy, not a guarantee: 1.5 GiB
  for an `ollama` engine and 0.5 GiB for a loopback `openai` one, which is
  expected to hold its model already. An Ollama behind the `openai` kind gets
  the lower one. Later memory pressure or model eviction can still break a
  request. The model stays loaded for five minutes; offers expire after four.
- On Linux the reserve is checked against available memory and the tightest
  cgroup limit from the seller's own group up to the root. An engine in a
  separately limited service or container is outside that path, so its own limit
  isn't checked.

## Transport and privacy

- [HTTPS peer transport](transports.md) requires a compatible buyer and
  end-to-end HTTP/2 with TLS at the seller. An older buyer sees a dual seller
  only over Iroh and cannot use an HTTPS-only seller. The HTTPS hostname becomes
  public with discovery. A buyer requesting relay-only excludes HTTPS. A seller
  requiring relay-only cannot enable HTTPS.
- Route labels are sampled observations, not proof of every packet's path.
- A direct connection reveals each peer's IP address. The relay always sees both
  IPs. Relay-only modes (`GYBLOS_RELAY_ONLY`, `GYBLOS_BUYER_RELAY_ONLY`) are
  checked offline only; off-host privacy is unmeasured.
- Without `GYBLOS_BUYER_RELAY_ONLY=1`, requiring a relay route doesn't hide the
  buyer's address.
- Relay-token handling is tested offline. A native bind and relay handshake are
  not covered by the offline suite.
- One relay (`na1`) exists.
- The JavaScript Iroh binding has no Intel Mac build and no DHT, pkarr or gossip
  API.
- The buyer masks the local home folder (when it is at least four characters),
  the user name inside a path (however short, so a one-letter account rewrites
  every one-letter segment) and a host name of at least six characters that
  carries a dot, a hyphen or a digit, so `ubuntu` and an all-letter
  `raspberrypi` stay as they are. A user name outside a path, a host name
  without one of those marks, a tool definition's description or schema, and any
  personal detail typed in a prompt still reach the seller and its engine
  provider.
- The mask matches the literal path, its forward-slash form and the
  backslash-doubled form a tool call's JSON carries. Other encodings — an
  escaped `\/Users\/...`, percent-encoding, or the Windows `\\?\` prefix — pass
  through unmasked. A machine named `localhost` is not masked because it
  identifies nobody.
- Restoring rewrites any `/home/user` or `/user` the model writes on its own,
  not only the placeholders the buyer inserted, because the two are
  indistinguishable. The user-name rule matches a complete path segment, so
  `/tmp/ana.log` and `/srv/ana-1/x` keep the name.
- The mask needs the home folder and the user name. When the operating system
  cannot report both, the buyer sends the conversation unchanged instead of
  rewriting text it cannot restore.

- The buyer also replaces the keys it recognizes with `GYBLOS_SECRET_` names
  ([ADR 0101](adr/0101-hide-recognized-keys.md)). It found 74.4% of the secrets
  in a public test set and 58% of the passwords. It misses a random value with
  no label or known start; most passwords in ordinary prose; a labelled password
  shorter than 6 characters or made of common words; another labelled value
  shorter than 12 characters or with fewer than two digits; a value shaped like
  a variable (`$name1`) or holding spaces; the part of a value after a bracket,
  comma, semicolon, quote or backslash, except in a quoted password without that
  same quote or in a `PASSWORD=` line; other places where a password shorter
  than 8 characters, or one that reads like an identifier (`test12`), appears; a
  URL password made only of letters; a recovery phrase; split or encoded keys;
  and anything in a tool definition.
- The buyer can also hide a public value that carries a secret's label, such as
  a token's address after `token:`. The seller then does not read it, a link in
  the answer that holds it shows the `GYBLOS_SECRET_` name, and a command that
  uses it does not run.
- Key hiding was not tested on Windows with a real coding tool.
- Values listed in `hidden-values.txt` are matched exactly, with the same
  capital letters, or in JSON-escaped, URL-encoded or Base64 form. A listed
  value that is split, written in another encoding such as HTML entities,
  encoded together with other text, or present in a tool definition still
  reaches the seller. The file holds the values unencrypted, and the buyer reads
  it only when it starts.
- A hidden key is not put back in a file path, in a file whose path field starts
  with `//`, `\\` or a web address, or in an address with `//`, `http:`,
  `https:` or `www.`, except a database address such as `postgres://`. Other
  ways to name a file on another machine are not recognized. In an answer it is
  also not put back where text is joined to it or after an HTML tag with
  attributes or code that looks like one (`cat <<EOF`, `i<n;`). Code that Aider
  or Cline reads from an answer does get it back there, but not in a web
  address, such as `https://user:password@host`, or after one in the same
  quotes.
- A shell command gets the key back only when it is `apply_patch` with a quoted
  heredoc and does nothing else, except a `cd` before it. A tool that writes
  files only with `cat` or `echo` cannot write a hidden key. The buyer replaces
  any other command that holds a hidden key with one that says why and fails,
  and the model reads its own command in the next request, unless it is longer
  than 8,192 bytes, the tool changed an earlier message or the buyer restarted.
  It finds the command in fields such as `command`, `cmd` or `script`; a tool
  that uses another field, or that types into a running program, receives the
  `GYBLOS_SECRET_` name.
- The buyer remembers the last 1,024 keys it gave back to each API key so that
  they stay hidden, and forgets them when it stops. A value that the model
  itself wrote first is not remembered. After a restart, a key or password can
  reach the seller when the conversation shows it only without its label or with
  text joined to it, and the original message is gone. A returned value longer
  than 8,192 characters is not remembered. One shorter than 8 characters, or one
  that reads like an identifier, can reach the seller from a file or a command's
  output.
- A type or variable name without quotes after a password label is not hidden,
  so an unquoted password made of capitalized words, such as `RedFoxJump`, and
  one shaped like a test name after `PASS:` reach the seller.
- A seller can test whether a guess is one of the hidden passwords, because a
  right guess in its answer comes back as a name.
- A seller can still ask a coding tool to read a key from a file and send it, or
  to write a script that holds the key and then run it. Only the tool's own
  permissions stop that.

## Admission limits and abuse

The seller limits work per Iroh identity, and identities are free to create. The
defaults below are configurable within hard ceilings
([Seller limits](configuration.md#seller-limits)).

- By default: eight connections in total, one control and one data connection
  and one active request per NodeId, two active requests globally, eight pending
  handshakes (two per source address), and 30 requests per NodeId, or 120 when
  they are answered and paid, within a shared 330-request minute.
- A stop connection and a recharge connection take none of those eight places.
  The seller accepts a stop only while it answers that buyer, and a recharge
  only from a buyer with an open channel. When the eight are taken, a new
  connection takes the place of the one that has been quiet longest, so a quiet
  buyer can lose its connection and has to connect again.
- A buyer that ends abruptly while a seller is still serving its paid request
  cannot connect to that seller again until the dead connection times out, about
  30 seconds. When nothing was being served, the first request on the new paid
  connection replaces the dead one at once. A seller that has not updated
  applies the 30 seconds in both cases.
- Free challenges and failed requests count, as before. Several identities that
  send free requests at once can deny new peers for the rest of the minute, with
  no payment. There is no Sybil resistance or availability guarantee.
- A disconnected peer has no reserved slot; reconnecting can wait for spare
  capacity or the next window.
- Source budgets use full IP addresses (IPv6 isn't grouped by prefix) and relay
  identities, which are cheap to replace. Peers behind one NAT share a source
  limit.
- Stuck native handshakes or writes can't be cancelled and can fill their
  bounded pools.
- These limits are tested with loopback Iroh only, not over relays or real
  networks.

## Discovery

[discovery.md](discovery.md) and
[discovery-index.md](discovery-index.md#security-model-and-limits) own the
details.

- There is no DHT or decentralized discovery; buyers rely on an index and their
  own record verification.
- Unreachable withdrawal delivery relies on signed-record expiry.
- Deleting or restoring the local public sequence state is unsupported. A lock
  from another computer, from a container with another host name, or from a Mac
  whose name then changed if it is virtual or ran a version up to 0.1.0-beta.19,
  is never replaced on its own
  ([left-over locks](recovery.md#left-over-lock-files)). Do not share one
  `GYBLOS_HOME` between computers. Two with the same host name can take the lock
  of each other, unless both are physical Macs that run a version after
  0.1.0-beta.19 and can read their hardware identifier. An empty lock of a
  version up to 0.1.0-beta.19 can also be taken from another computer, under any
  name, while its process is suspended. Windows power-loss durability is
  unverified.
- Readiness checks are skipped while inference runs. An engine that ignores
  abort holds the single check slot and keeps availability closed until it
  settles.

## Local files

- Keys, journals and diagnostics live in the product home, one directory per
  role: `~/.gyblos/` for an installed release, `.local/gyblos/` in a checkout,
  or `GYBLOS_HOME`. Models and the tokenizer are in its `artifacts/` directory.
  Never share role directories.
- Legacy `.local/p2p`, `.local/devnet` and `.local/ollama/models` data is never
  migrated automatically; startup refuses until you move it by hand
  ([Local home](running-a-node.md#local-home)). The check is local and
  existence-based only.
- `.env` is not loaded; set variables in the process environment.
- Funding the roles is manual.

## Test coverage

The offline suite uses synthetic inputs, mocked RPC, native loopback Iroh and
one saved public finalized payment pair. It doesn't establish a fresh chain
audit, public relay compatibility, exactly-once settlement or physical recovery
of a signed offer. Unsigned modified payment variants in the fixture never ran
on chain. See [tests/README.md](../tests/README.md).
