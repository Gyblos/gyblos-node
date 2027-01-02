# Operational diagnostics

Operational diagnostics are private local logs that say where an operation
failed: which component, operation and phase, with a static error code. They
never hold content and never leave the machine.

| Record                    | Purpose                           | Default          | Stored                                  | Leaves the machine                           |
| ------------------------- | --------------------------------- | ---------------- | --------------------------------------- | -------------------------------------------- |
| Diagnostics (this page)   | Where a local operation failed    | On, level `warn` | `<role>/diagnostics/` in the local home | No                                           |
| [Telemetry](telemetry.md) | Measured activity per request     | File off         | `<role>/telemetry/` when the file is on | Release builds upload observations (opt-out) |
| [Receipts](receipts.md)   | Signed evidence of each execution | On               | The role's receipt store                | Release builds upload receipts               |

Their schemas, settings and retention are independent. Turning on telemetry
doesn't turn on diagnostics, and there is no diagnostic upload.

## Reading logs

```sh
gyblos logs --role buyer
gyblos logs --role buyer --follow --level error
gyblos logs --role buyer --json --component buyer-http --operation chat
gyblos logs --role lab --correlation-id CORRELATION_ID --limit 100
```

From a checkout, use `pnpm gyblos` instead of `gyblos`. Replace `CORRELATION_ID`
with the `correlationId` of a record you already found.

- `--role` is `buyer`, `seller` or `lab`; the default is `seller`. The seller
  records failures in payment channels, listeners, rent sweeps, cached-input
  writes and local earnings estimates (see [Coverage](#coverage)).
- `--level` is `debug`, `info`, `warn` or `error`.
- `--limit` accepts 1 to 1000 records (default 100). With `--follow`, it bounds
  the initial tail; new matching records then print until you cancel.
- Human and `--json` output show the same projected fields. `--json` writes one
  result document per record, one per line, so the stream keeps working with
  `--follow`; a usage or read failure writes one failure document.

The command is local and read-only. It doesn't create a missing home, refuses
unsafe paths and files with a static error, and treats a missing directory as an
empty result. It never reads `service.log`, telemetry files, journals or receipt
bodies.

## Configuration

The buyer reads these `config.toml` settings at startup:

```toml
[diagnostics]
enabled = true
level = "warn"
```

Diagnostics are on by default at level `warn`. Levels, in order, are `debug`,
`info`, `warn` and `error`; `debug` adds metadata only, never content. There is
no environment override. The seller uses the same validated `[diagnostics]`
settings for its local payment-channel records. The desktop main process reads
them from `<userData>/config.toml`, and its withdraw utility from the selected
network's buyer home (`<userData>/mainnet/config.toml` on mainnet); an
unreadable file falls back to the defaults and never stops a withdraw.
[configuration.md](configuration.md) has the key reference.

`packages/config/src/home.ts` owns the paths:

- product: `<GYBLOS_HOME>/<buyer|seller>/diagnostics/`;
- lab: `<GYBLOS_LAB_HOME>/diagnostics/`, only when the caller composes it.

## Coverage

- **Seller transport.** Component `seller-transport`, operation `listen`. Phase
  `startup` records a dual seller starting with one route. Phase `runtime`
  records a listener ending while the seller is running. Codes are
  `SELLER_RELAY_OFFLINE` and `SELLER_HTTPS_OFFLINE`. Phase `cleanup` records
  `SELLER_LISTENER_CLEANUP_FAILED` if the Iroh relay watcher or a listener
  cannot be released during startup. These records omit the origin, addresses,
  certificate and exception. A DNS outage alone does not close a listener.

- **Buyer HTTP boundary.** Admission refusals, invalid input, execution
  failures, request deadlines and client disconnects. Each admitted chat request
  emits at most one terminal failure. A question refused because the network did
  not answer the seller's identity check records
  `SELLER_VERIFICATION_UNAVAILABLE`. Other selection failures retain their
  catalog code, including `NO_SELLER_CANDIDATES`, `PINNED_SELLER_REJECTED`,
  `SELLER_RATE_LIMITED` and `NO_ACCEPTABLE_CONTROL_OFFER`. These records omit
  the seller, retry time and refusal text. At level `debug` the buyer also
  records successful chat and count-token completions, without content. Each
  chat record carries the request's `timing` block; see
  [request-timing.md](request-timing.md).
- **Desktop buyer start.** Component `buyer`, operation `start`, phase `start`,
  level `warn`: when a start of the desktop app's buyer fails with an error, the
  record names its startup code, such as `BUYER_RUNTIME_UNAVAILABLE` when
  another process still holds the buyer home, or `BUYER_STARTUP_FAILED` when the
  error has none. It goes to the selected network's buyer home and holds no path
  or error text.
- **Buyer key ledger.** A failed durable write emits
  `BUYER_KEY_LEDGER_WRITE_FAILED` with component `buyer-key-ledger`, operation
  `persist` and phase `write`. The record omits key and request identifiers.
- **Buyer RPC routing.** Component `buyer-rpc-route`, operation `route`, level
  `debug`, for a signed-in mainnet buyer whose reads go through the Gyblos RPC
  proxy ([rpc-proxy.md](rpc-proxy.md)). A failed or invalid RPC token request
  records `BUYER_RPC_TOKEN_UNAVAILABLE` in phase `token`. A read that falls back
  to the public RPC records `BUYER_RPC_PROXY_REFUSED` (a non-2xx answer) or
  `BUYER_RPC_PROXY_UNREACHABLE` (a network failure or no answer in time) in
  phase `proxy`. After a proxy failure the buyer skips the proxy for five
  minutes; those reads record nothing. The records omit the token, the request,
  the status and the URL.
- **Buyer chain reads.** Component `buyer-rpc-read`, operation `read`, level
  `warn`, for the Solana reads of the buyer's channel pool: opening a channel,
  replacing one, their proofs and the balance check before a deposit. A read
  that loses its connection, or gets an HTTP 5xx, a JSON-RPC internal error, an
  unhealthy node or a node behind the requested slot, is asked again up to
  twice, after 250 and 500 ms, inside one 20 s limit. A read that still fails
  records one `failure` whose phase is the RPC method, such as
  `getSignaturesForAddress`, and whose code is the reason:
  `BUYER_RPC_READ_UNREACHABLE` (no connection, or an answer cut halfway),
  `BUYER_RPC_READ_REFUSED` (an HTTP error status), `BUYER_RPC_READ_ERROR` (a
  JSON-RPC error), `BUYER_RPC_READ_INVALID` (an unusable answer) or
  `BUYER_RPC_READ_TIMEOUT` (the limit passed, also when slow failed attempts
  used it up). A read that succeeds on a retry and a cancelled read record
  nothing. The record holds no URL, address, signature, status or error text.
  Other reads that share this transport, such as channel checks and the balance
  the app shows, are asked again in the same way but record nothing here.
- **Buyer listing record.** Component `buyer-listing`, operation `record`. When
  the confirmed-listing store cannot be read, it records
  `BUYER_LISTING_READ_FAILED` in phase `read`. When a chosen listing cannot be
  written to the buyer config, it records `BUYER_LISTING_RECORD_FAILED` in phase
  `write`. When the config lock cannot be released after a recording, it records
  `BUYER_LISTING_LOCK_RELEASE_FAILED` in phase `release`. A release failure
  never replaces the write failure, and a listing written before a release
  failure still counts as recorded. The records omit owner, seller, model, price
  and error text.
- **Buyer catalog routes.** A failed refresh of the network catalog that serves
  the buyer's model list (open discovery with no pinned seller, or
  `catalog_models`) emits one `BUYER_CATALOG_REFRESH_FAILED` warning with
  component `buyer-catalog`, operation `routes` and phase `refresh`. The record
  omits model names, seller identifiers, URLs and error text.
- **Buyer auth Worker.** Component `buyer-auth` in the Worker's own logs, not
  the local home. Each `UNAVAILABLE` response emits `BUYER_AUTH_UNAVAILABLE`
  with its phase and a status class, network, timeout or allowlisted GitHub
  code. A failed delete of a closed challenge emits `BUYER_AUTH_CLEANUP` with
  phase `d1`. See [buyer-auth.md](buyer-auth.md#session-api). The record holds
  no token, code, ID or upstream body.
- **Lab tool acceptance workers.** Validated phase frames while starting,
  requesting, verifying, cancelling and closing resources. On failure the parent
  adds the child's exit code, signal and stdout/stderr byte counts, never raw
  stderr. The duration runs from when the parent began spawning the child. If
  the child never starts, the last phase is `startup`. A phase is the last
  observed boundary, not proof of a cause.
- **Interrupted buyer payment channels.** Component `buyer-channel`, operation
  `settle-interrupted`, phase `cleanup`. An unconfirmed close records
  `INTERRUPTED_CHANNEL_CLOSE_UNCONFIRMED`; the original stream failure still
  reaches the client.
- **Unsent reservations.** Component `buyer-channel`, operation
  `release-unsent`, phase `cleanup`. A failed release after local admission
  records `UNSENT_RESERVATION_RETAINED`. Keep the reservation for review.
  Preserve the original cancellation or failure even if the diagnostic fails.
- **Answers whose payment waits.** Component `buyer-channel`, operation
  `approve-answer`, phase `send`: when the seller does not acknowledge the
  signature of an answer that the buyer checked and delivered, the buyer records
  `ANSWER_APPROVAL_PENDING` as a warning. That payment stays pending with that
  seller until the buyer sends the same signature again.
- **Overbilled declared usage.** Component `buyer-channel`, operation
  `declared-usage`, phase `verify`: when a declared seller's input count is
  above the most tokens the text that was sent can credibly hold, or its output
  count above those of the delivered text, the buyer records
  `DECLARED_USAGE_OVERBILLED` as a warning on a delivered answer, still pays the
  approved bill, and prefers other sellers. The third one in 24 hours, without
  counting a small excess in the input, stops that seller for paid requests for
  an hour, while its free offers stay available
  ([ADR 0062](adr/0062-stop-an-overbilling-seller-for-an-hour.md)). The record
  holds no model id, channel id, count or text.
- **Buyer channel close.** Component `buyer-channel`, operation `close`, phase
  `cleanup`: when `gyblos buyer channels close` cannot stop the buyer it
  started, it records `CHANNEL_CLOSE_BUYER_STOP_FAILED`; the close result still
  prints and no error text is kept.
- **Unanswered buyer requests.** Component `buyer-channel`, operation
  `seller-proof`, phase `verify`: when the seller gives no usable snapshot
  through the bounded retries (silent, unreachable, or answering with an error,
  including a different channel), the buyer records `SELLER_PROOF_UNREACHABLE`,
  and the pool stays blocked until the channel settles on chain. The record
  holds no reply, channel id or error text.
- **Buyer channel usage.** Component `buyer-channel`, operation `record-usage`,
  phase `write`: when the buyer cannot write the models used on a pool channel,
  it records `CHANNEL_USAGE_WRITE_FAILED`. The record holds no model id, channel
  id or error text, and never changes the paid request.
- **Idle and expired buyer payment channels.** Component `buyer-channel`,
  operation `return-expired`, phases `reconcile` and `withdraw`: when the seller
  reconcile of an idle or expired channel throws while the job is running, the
  buyer records `EXPIRED_CHANNEL_RECONCILE_FAILED` and then applies the usual
  withdrawal rule. A seller reconcile stopped by an abort, for example at
  shutdown, or a seller host that cannot be looked up, records the same code and
  withdraws nothing. A channel whose withdrawal the buyer has already started
  (journal state closing) skips the reconcile, so an abort there can record
  `EXPIRED_CHANNEL_WITHDRAW_FAILED` instead. A withdrawal that throws records
  `EXPIRED_CHANNEL_WITHDRAW_FAILED`; a withdrawal that returns an unverified or
  refused result records nothing. The records hold no channel id, seller id or
  error text, and a diagnostics failure never changes the withdrawal.
- **Buyer paid re-quote.** Component `buyer-paid`, operation `requote`. When a
  re-quote of a paid answer fails, it records one diagnostic per failed step: in
  phase `select` when asking the same seller for a new quote fails, in phase
  `reread` when the price re-read that follows a refused re-quote fails (the
  `select` record is kept), and in phase `attempt` when the re-quoted attempt
  fails. An abort during the `select` or `reread` step is not recorded, while an
  abort of the re-quoted attempt is. The code is the session, paid-execution,
  protocol or fixed diagnostic code of that error; the error text is never
  recorded. A diagnostics failure never changes the outcome. A new quote refused
  after it is received (another seller or kind, a higher maximum or price) is
  not recorded.
- **Recharges of an open buyer channel.** Component `buyer-channel`, operation
  `recharge`: phase `send` with `CHANNEL_RECHARGE_FAILED` when a recharge could
  not be prepared, sent or accepted, and phase `settle` with
  `CHANNEL_RECHARGE_UNSETTLED` when the chain does not show in time whether it
  landed. The question that waits for it continues with a new channel.
- **Idle buyer deposits freed for a new seller.** Component `buyer-channel`,
  operation `free-idle-deposit`, phase `close`: `IDLE_DEPOSIT_CLOSE_FAILED` when
  observing or closing an idle channel throws, and
  `IDLE_DEPOSIT_CLOSE_UNSETTLED` when its close returns no settlement in time. A
  second record of the same operation, phase `refusal`, holds the session or
  paid-execution code of the error, for example the seller's busy code. No
  record holds error text.
- **Earlier closes a buyer could not finish.** Component `buyer-channel`,
  operation `finish-previous-close`, phase `close`: `PREVIOUS_CLOSE_UNFINISHED`
  when a question needs the earlier channel of its seller closed and the close
  cannot be proven. The question is refused as never sent. The record holds the
  typed cause when there is one, and no error text, seller address or amount.
- **Buyer payment channel preparations.** Component `buyer-channel`, operation
  `prepare-channel`, phase `prepare`: when a preparation started by the desktop
  or `gyblos buyer start --prepare` fails while the buyer is running, it records
  one `failure` at level `warn` with the typed session, protocol or private-file
  code (`PRIVATE_FILE_UNAVAILABLE`) when the error carries one, otherwise the
  buyer error code. The record holds no error text, seller address or amount.
- **Unsent buyer payment channel openings.** Component `buyer-channel`,
  operation `reconcile-opening`, phase `reconcile`: when a seller is picked, the
  probe runs, under the gates in
  `packages/buyer/src/channel-reconcile-observer.ts`, for the pool entries that
  `openingProbeable` accepts, and checks whether the opening provably never
  landed. At level `debug`, a proven absence records one `success` with
  `PAYMENT_SESSION_OPENING_ABSENT` when the reservation is released through the
  pool the buyer already holds, once per released opening however many checks
  waited on it. A probe that cannot prove absence and throws records one
  `failure` per probed opening: the typed session code when the error carries
  one. A private-file failure on the channel journal (its lock or file) records
  `PRIVATE_FILE_UNAVAILABLE` with cause `unavailable`. Otherwise the buyer error
  code applies (`EXECUTION_INTERRUPTED_OR_UNKNOWN` when no mapping applies). A
  refused release records nothing and keeps spending blocked. A probe stopped by
  an abort or by the pass budget records nothing. A failed refund-proof read
  records `PAYMENT_SESSION_UNVERIFIED` and leaves the outcome unproven. Startup,
  periodic and idle-release passes use the same probe. A startup pass that
  cannot read the pool records one `failure` for the same phase. The records
  hold no channel id, seller id, signature, address or error text.
- **Buyer pool recovery.** Component `buyer-pool`, operation `recover`, phase
  `catalog`: a channel catalog that still refuses after journal-hint
  reconciliation records one `error` — the typed session code when the failure
  carries one, otherwise `BATCH_POOL_CATALOG_REFUSED` — only while a recovered
  or named channel result still reaches the caller; when no hint produced one,
  the refusal itself propagates. Channel identifiers and error text are never
  kept.
- **Buyer paid withdrawal.** Component `buyer-withdraw`, operation `withdraw`: a
  `pnpm buyer:withdraw:paid` run records each channel row that carries a failure
  code and the run's own thrown failure. The phase names the boundary that
  refused: `setup` (role, lock and network checks), `pool` (local journal
  accounting), `opening` (original-opening verification), `observation`
  (finalized chain evidence) or `withdrawal` (signing and sending). Codes come
  only from the session and node catalogs; unknown failures record
  `BUYER_WITHDRAW_FAILED`. Channel-level refusals (`PAYMENT_SESSION_INVALID`,
  `_BINDING`, `_BUSY`, `_CLOSED`, `_LIMIT`) are `warn`; the rest are `error`.
  The printed per-channel JSON reports the same boundary in `failurePhase`; the
  record itself holds no channel, wallet or endpoint values. The desktop app's
  single-channel withdraw writes the same records from its utility process.
- **Desktop recovery and network switch.** The desktop main process records into
  `<userData>/buyer/diagnostics` on both networks. The buyer utility that runs a
  withdraw step records its `buyer-withdraw` failures in the selected network's
  buyer home: `<userData>/mainnet/buyer/diagnostics` on mainnet and
  `<userData>/buyer/diagnostics` on devnet. Component `desktop-recovery`,
  operation `withdraw`: phase `step` records a busy buyer (`RECOVERY_BUSY`), an
  unavailable paying key (`RECOVERY_PAYER_MISSING`), a failed or timed-out
  utility (`RECOVERY_STEP_FAILED`), a missing or unreadable result
  (`RECOVERY_NO_RESULT`, `RECOVERY_STEP_UNREADABLE`), a refused or failed
  withdraw (`RECOVERY_REFUSED`, `RECOVERY_WITHDRAW_FAILED`) and unreadable
  withdraw state (`RECOVERY_STATE_FAILED`); phase `list` records unreadable
  withdraw state (`RECOVERY_STATE_FAILED`), and phases `list`, `start` and
  `open` record `RECOVERY_HANDLER_FAILED`. Component `desktop-channels`,
  operation `list`, phase `list`, records `CHANNEL_LIST_FAILED` when the buyer's
  channel list cannot be read; an unavailable SOL balance is listed as unknown
  and records nothing. Phase `elsewhere` records `CHANNEL_ELSEWHERE_UNREAD` once
  when the search for the wallet's channels on the network starts failing, or
  finds more than the window accepts, and again only after it worked in between.
  Operation `close` records `CHANNEL_CLOSE_FAILED` (phase `close`) when closing
  a channel on purpose fails before the buyer answers, and also (phase
  `late-withdraw`) when the wallet withdraw started by a late no-settlement
  answer fails; `CHANNEL_RETRY_FAILED` (phase `retry`) records when asking the
  wallet to return a deposit again fails. These records hold no model id or
  channel id and never change the withdraw; the seller's own answer, including
  no answer, records nothing. Component `desktop-links`, operation `open`,
  records `LINK_OPEN_FAILED` (phase `open` or `report-bug`) when the system
  browser refuses a link the desktop built; the record holds no URL. Component
  `desktop-network`, operation `switch`, records `NETWORK_SAVE_FAILED` (phase
  `save`) and `NETWORK_OPEN_FAILED` when reopening the previous network after a
  failed save (phase `open`). Records hold no channel, wallet, path or error
  message, and a diagnostics failure never changes the withdraw or the switch.
- **Seller payment channels.** Component `seller-channel` records one primary
  record per failed operation attempt from the authenticated, bound buyer
  (`prepare`, `open`, `execute`, `approve`, `snapshot`, `close`, `resume-block`,
  `top-up`). The peer check and concurrent-request guard precede recording.
  Admission and backend failures during preparation, first opening and renewal
  are covered. The default phase is `exchange`. During `execute`, the first
  observed failure in a tracked step sets a more specific phase. The model
  generation step uses `model`, including inference checks. Delivery and
  checkpoint exchange use `stream`. Reservation, checkpoint persistence, payment
  acceptance and release use `writer`. A failed acceptance within a stream keeps
  the writer phase as the error propagates. Additional engine detail carries the
  same phase and local correlation ID. Each concurrent attempt has its own
  context even if two operations reject with the same error object. The context
  stores only the phase. Never join the log to a caller-supplied request
  identifier.

  A phase identifies where a failure surfaced. Use the session records and chain
  observation for charge and recovery decisions. Earlier records with only
  `exchange` cannot distinguish these steps. Codes come only from catalogs:
  - the payment SDK's error name when the failure carries one, even when a
    session layer replaced it with a generic code (for example
    `invalid_batch_settlement_svm_settlement_simulation`: the SDK reported a
    simulation failure for this attempt);
  - otherwise the typed session, payment or channel code;
  - otherwise `SELLER_CHANNEL_FAILED`.

  A failed cleanup adds a second `error` record to the same operation, with the
  same correlation ID, while the first record keeps the primary failure:
  `SELLER_OPENING_RELEASE_FAILED` when a failed opening could not release its
  channel, and `SELLER_UNBILLED_RELEASE_FAILED` when an engine failure could not
  release its unbilled request (the buyer releases its side when it reconciles).

  An engine failure on a paid request adds another `error` record the same way.
  The first keeps `PAID_EXECUTION_ENGINE_UNAVAILABLE`, which is all the buyer
  sees; the added one holds the engine's own code: `ENGINE_REQUEST_REJECTED`
  (the provider refused the request, HTTP 400 or 422), `ENGINE_AUTH_FAILED` (the
  key), `ENGINE_QUOTA_EXHAUSTED` (no credit), `ENGINE_RATE_LIMITED`,
  `ENGINE_UNAVAILABLE` (no connection, a server error or any other refusal),
  `ENGINE_INTERRUPTED` (the stream broke after some text), `ENGINE_TIMEOUT` or
  `ENGINE_INVALID_RESPONSE` (the answer cannot be served, before or after text).
  When the provider refuses a request that carried options (such as
  `temperature`), the first record is a `warn` with
  `PAID_EXECUTION_UNSUPPORTED`, which is what the buyer sees, and the added one
  is `ENGINE_REQUEST_REJECTED`: check the offer's `options`. The provider's
  status, body and message are never recorded.

  `SELLER_CHAIN_STALE` (`error`) marks a paid request refused when it is
  reserved (plain or block mode) because the seller has not seen the channel
  open on chain for `BATCH_SESSION_DEFAULTS.chainStaleMs` (5 minutes): its RPC
  failed, stopped advancing or did not find the channel. The buyer reports the
  request as declined (`PAYMENT_SESSION_REQUEST_DECLINED`): it is not charged,
  and the prompt is not resent automatically.

  `SELLER_UNDELIVERED_OUTPUT_UNBILLED` (`warn`, outcome `success`) says that the
  provider of a declared offer counted output the seller did not deliver, such
  as the reasoning of a model that keeps thinking at `off`, and that the seller
  left it out of the bill. The answer is delivered as usual. It is recorded once
  per payment channel each time the seller opens or loads it. The provider can
  still charge the seller for that output, so turn thinking off in the model or
  stop selling it at `off`.

  Refusals a buyer can cause (`PAYMENT_SESSION_INVALID`, `_BINDING`, `_BUSY`,
  `_CLOSED`, `_LIMIT`, `_REQUEST_DECLINED`, `PAID_EXECUTION_BUDGET_EXHAUSTED`,
  `PAID_EXECUTION_UNSUPPORTED`) are `warn`; the rest, with `SELLER_CHAIN_STALE`,
  are `error`. The error text is never kept: it can hold transactions, addresses
  or RPC URLs. A failed attempt does not establish the outcome of earlier
  attempts. Check confirmed chain state and local recovery status before
  considering a retry.

- **Seller cached input.** Component `seller-cached-input`, operation `record`,
  phase `write`: when `cached-input.json` cannot be written, the seller records
  one `SELLER_CACHED_INPUT_WRITE_FAILED` per start. It keeps counting in memory
  and tries again after the next answer. The record holds no model, path or
  error text, and the failure never changes an answer or its payment.

- **Seller earnings.** Component `seller-earnings`, operation `record`, emits
  `SELLER_EARNINGS_READ_FAILED` in phase `read`, `SELLER_EARNINGS_SAMPLE_FAILED`
  in phase `sample` or `SELLER_EARNINGS_WRITE_FAILED` in phase `write`. Each
  code is recorded at most once per start. A corrupt file leaves the seller
  without prior totals. The next valid sample starts a new history. Failures in
  local estimates never change admission, signed rates or settlement.

- **Seller rent sweeps.** Component `seller-rent`, operation `reclaim`: one
  record per failed step of the sweep that returns the rent of finished channel
  accounts to the fee payer. Phase `scan` records `SELLER_RENT_SCAN_FAILED`;
  `reclaim` records `SELLER_RENT_RECLAIM_FAILED` for each refused or failed
  reclaim, each failed status lookup and each sent reclaim that did not land;
  the channel is tried again on every later sweep; `record` records
  `SELLER_RENT_RECORD_FAILED` when a landed reclaim's receipt could not be read
  or its total could not be added (the channels still count, with zero lamports
  for an unreadable receipt); `sweep` records `SELLER_RENT_SWEEP_FAILED` for an
  unexpected failure. Records hold no address, signature or error text, and a
  failed sweep never changes payment, settlement or admission.

- **Desktop buyer API key files.** Component `desktop-usdc-api`, operation
  `agent-key-file`. A failed save of a new key's file records one
  `USDC_API_KEY_FILE_STORE_FAILED` (`warn`) in phase `store`, when a create,
  revoke or connect command runs. A failed removal of a revoked key's file
  records one `USDC_API_KEY_FILE_REMOVE_FAILED` (`error`) in phase `remove`,
  when a create or revoke command runs. A failed removal of the previous file a
  tool replaces records the same code in phase `remove` when a connect command
  runs. Records carry no key, path or error text.

- **Desktop channel inspection.** Component `desktop-funding`, operation
  `channel-inspect`. A failed inspection of the buyer's channel records one code
  in the phase where it failed: `connection` (`CHANNEL_INSPECT_NO_CONNECTION`,
  `CHANNEL_INSPECT_STALE_CONNECTION`); `request` (`CHANNEL_INSPECT_TIMEOUT` and
  `CHANNEL_INSPECT_REQUEST_FAILED`, including a body that breaks or times out
  while it is read); and `response` (`CHANNEL_INSPECT_POLICY_CHANGED` for 412,
  `CHANNEL_INSPECT_REJECTED` for 400, `CHANNEL_INSPECT_UNAUTHORIZED` for 401,
  `CHANNEL_INSPECT_FORBIDDEN` for 403, `CHANNEL_INSPECT_UNAVAILABLE` for 503,
  `CHANNEL_INSPECT_UNEXPECTED_STATUS` for any other refusal, and
  `CHANNEL_INSPECT_INVALID_RESPONSE` for an answer that is not JSON, is too
  large or does not match the schema). Every code is `warn` except
  `CHANNEL_INSPECT_INVALID_RESPONSE`, which is `error`. Records hold no request,
  response or error text, and a diagnostics failure never changes the
  inspection: the channel status stays unverified.

- **Desktop wallet balance.** Component `desktop-funding`, operation `balance`,
  level `warn`. A balance read that leaves the figures unknown records one code
  for the step that failed: in phase `source`, `BALANCE_BUYER_UNAVAILABLE` (no
  buyer is connected), `BALANCE_SOURCE_UNAVAILABLE` (the wallet or its RPC could
  not be resolved) or `BALANCE_SELLER_UNRESOLVED` (the selected seller is no
  longer listed); in phase `channel`, `BALANCE_CHANNEL_UNAVAILABLE` (the buyer's
  channel or pool for that seller could not be read); in phase `read`,
  `BALANCE_BUYER_CHANGED` (the buyer changed its wallet or policy during the
  read), `BALANCE_USDC_UNAVAILABLE` or `BALANCE_SOL_UNAVAILABLE` (no RPC the
  read may use gave a figure). The same code is recorded once until it changes
  or a read succeeds, separately for reads with and without a selected seller.
  Records hold no address, amount, URL or error text, and a diagnostics failure
  never changes the balance shown.

- **Desktop wallet creation.** Component `desktop-wallet`, operation `create`.
  An attempt that starts creating a wallet records one `WALLET_CREATE_FAILED` in
  the phase it reached: `protect` (encryption or its verification), `publish`
  (claiming `wallet-v1` and writing the record) or `verify` (reading the
  published record back, so this phase follows the write). An explicit attempt
  that only reads an existing wallet records nothing, including one whose record
  cannot be decrypted. When the attempt's own directory cannot be discarded — it
  holds a record or another file, the path no longer names the directory the
  attempt created, or the removal itself fails — a second
  `WALLET_CREATE_CLEANUP_FAILED` with phase `cleanup` follows and the directory
  is kept. Records hold no key, path, address or error text, and a diagnostics
  failure never changes the reported wallet status.
- **Desktop wallet library lock.** Component `desktop-wallet`, with the
  operation of the wallet diagnostics. `WALLET_LIBRARY_OWNER_INVALID` (level
  `warn`, phase `lock`) records a lock whose owner record is malformed,
  oversized or unreadable: the lock stays busy. `WALLET_LIBRARY_CLEANUP_FAILED`
  (level `error`, phase `cleanup`) records a failed removal of a temporary lock
  directory, or a failed release after the work finished. When the work itself
  failed, its original error is kept and the release failure is only recorded.
  Records hold no owner record content, path or error text.

- **Desktop startup unlock.** Component `desktop-wallet`, operation `unlock`.
  When the app opens a stored wallet and cannot unlock it (the OS denies access,
  secure storage is unavailable, or the read fails), one
  `WALLET_AUTO_UNLOCK_FAILED` is recorded in phase `read` at warning level.
  Nothing is recorded when no wallet record exists, when a readable legacy key
  file holds the wallet locked, when the wallet has no onboarding marker, or
  when the app is closing. The record holds no key, path, address or error text.

- **Desktop wallet restore.** Component `desktop-wallet`, operation `restore`.
  When a restore installs the wallet but cannot record that its recovery file
  was checked, one `WALLET_BACKUP_RECORD_FAILED` is recorded in phase `verify`
  at warning level. The restore still succeeds and the **Billing** reminder
  stays. Nothing is recorded when the app is closing. The record holds no key,
  path, address or error text.

- **Desktop catalog lookup.** If a signed search result has more pages and the
  next page fails, the main process writes one local warning to stderr. The code
  is `CATALOG_PAGE_FAILED`, operation `lookup`, phase `continuation`. The record
  omits model and seller identifiers, URLs, cursors and error text. The picker
  can still use verified listings from pages it received.

- **Desktop catalog refresh.** If a background refresh of the network catalog
  fails, the main process writes one local warning to stderr and tries again
  after five seconds. While the index stays down, there is one warning per
  attempt. The code is `CATALOG_REFRESH_FAILED`, component `desktop-catalog`,
  operation `browse`, phase `refresh`. The record omits model and seller
  identifiers, URLs and error text.

- **Model verifier output publication.** Component `model-verifier`, operation
  `publish-output`, phase `cleanup`: failure to remove the temporary staging
  directory after output publication fails. The only code is
  `OUTPUT_CLEANUP_FAILED`, with outcome `cleanup_failure` and a fixed cause
  category. The one-shot verifier command emits the content-free record as JSON
  on stderr before its separate `ok:false` result; it is not stored in buyer,
  seller or lab diagnostic logs.

- **Seller probe cleanup.** Component `seller-probe`, operation `run`, phase
  `cleanup`: failure to close the session, the receipt uploader, the endpoint or
  telemetry after a `pnpm seller-probe --once` run. The only code is
  `CLEANUP_FAILED`, with outcome `cleanup_failure` and a fixed cause category.
  The one-shot command emits the content-free record as JSON on stderr before
  its result; a run that already failed keeps its own code.

- **Agent setup.** Component `agent-setup`, operation `write`, from
  `gyblos buyer agent <tool> --write` (buyer records in
  `<GYBLOS_HOME>/buyer/diagnostics`) and from the desktop app's agent
  connection. When the writer cannot remove a backup or staging file it created,
  or cannot release its write lock, it records one `warn`
  `AGENT_SETUP_CLEANUP_FAILED` with outcome `cleanup_failure`, in the phase of
  the file: `backup` (a `.before-gyblos` copy or an archived stale profile),
  `temporary` (the staging file beside the target) or `lock` (the write lock,
  whether the write succeeded or failed). The write keeps its own result: it
  still fails with its own error, or still succeeds when the file was written.
  Records hold no path, tool name, endpoint or error text, and a diagnostics
  failure never changes the write. The desktop app's removal of an agent key
  file is not recorded by this component.

- **Seller credit budget.** Component `seller-credit`, operation `budget`,
  records `CREDIT_BUDGET_FAILED` in phase `persist` when private accounting
  fails and `CREDIT_BUDGET_UNLOCK_FAILED` in phase `release` if the lock cannot
  be released. An accounting failure refuses the credit reservation, or keeps an
  amount that was due back. A cleanup failure preserves the result. Both omit
  model, amount, path and exception text.

- **Cleanup.** `withDiagnosticCleanup` records cleanup failures separately and
  preserves the original thrown value, including `undefined`. A cleanup failure
  after successful work still fails the operation. Nested receipt-startup
  cleanup is not instrumented, so a cleanup failure there can hide its original
  startup error.

Other seller, transport, discovery and payment paths write no diagnostics,
except the buyer paid re-quote above. Other service output does not pass through
this channel unless listed above.

## Record contract

`packages/runtime` owns the envelope, the severity, outcome and cause
vocabularies, projection, bounded private persistence and the read-only reader.
Each producer owns its component, operation, phase, scenario and error-code
catalogs in its `constants.ts` and passes them to `createDiagnostics`. Map
unknown errors to a known code and a fixed cause category; never copy `.code`,
`.message`, `.stack` or `.cause` from a thrown object.

A record holds:

- schema version, random event and correlation IDs, UTC timestamp, build version
  (`source` for source runs) and level;
- component, operation, phase, canonical code, outcome, cause category and
  monotonic elapsed milliseconds;
- optionally, scenario, child exit code, signal and output byte counts;
- for a failed seller settlement, optionally a chain error kind from a closed
  list (`instruction_error`, `insufficient_funds_for_fee`,
  `blockhash_not_found`, `blockhash_expired`, `account_not_found`,
  `insufficient_funds`, `other`), the failing instruction index (0 to 255) and
  the custom program error number (0 to 4294967295). The SDK's settle message is
  read only to choose these values and is never stored.

IDs are generated locally, never taken from client headers, receipt digests or
identities. Records never hold prompts, responses, model names, payloads,
endpoints, addresses, payment signatures, authorization headers or raw exception
strings.

Projection reads own data properties only, ignores unknown fields and never
calls getters or `toJSON`. The reader parses files as `unknown`, validates the
common envelope and prints only projected metadata. An unknown complete record
fails with `DIAGNOSTICS_UNAVAILABLE`; an unfinished last line is withheld. The
reader never repairs files.

## Lifecycle

- The logger is lazy: no file exists until an enabled event meets the minimum
  level.
- The buyer owns its logger and closes it after its resources stop. The buyer
  host exposes `diagnostics()` health.
- A library caller can inject its own `DiagnosticSink` into `startFreeBuyerHttp`
  and owns that sink. Sink callbacks must be synchronous and non-blocking;
  thrown errors are isolated, but a blocking callback still blocks.
- `runToolAcceptance({ diagnostics })` accepts the same sink. By default it
  writes failure JSONL to stderr and opens no product or lab home. To keep lab
  failures, compose `createDiagnosticLog(labLayout(environment).diagnostics)`
  with an explicitly selected lab environment, pass `log.write`, and await
  `log.close()` in `finally`.
- Use temporary homes in tests. Never validate with a real operator profile.

## Bounds and evidence limits

Storage uses the private log (`PRIVATE_LOG_LIMITS` in `@gyblos/config`):

- private directories and files, no-follow opens and single-link checks;
- at most 16 files of 4 MiB, 4 KiB per record and 128 queued records;
- a 2-second drain budget and at most three rotations per process.

Health reports degraded storage and dropped records. Logging never waits for
disk on an inference path, and never authorizes a retry, payment, fallback or
longer deadline.

The log is best effort. A crash, forced kill, storage failure, full queue or
exhausted pool can lose records, so a missing record is not proof of success.
Keep diagnostic captures private and outside Git; they are not receipt evidence.

## Investigating a failure

Follow the
[shared diagnostic procedure](../.agents/skills/gyblos-diagnostics/SKILL.md).
Public handoffs contain only curated metadata, exact test counts and the limits
of the conclusion. A passing repetition does not explain an earlier failure:
prove a suspected bug with a failing assertion before you change behavior, then
rerun the relevant regression and all required checks.
