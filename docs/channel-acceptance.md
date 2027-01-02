# Concurrent payment channel acceptance

This is the working checklist for a reusable channel shared by one buyer and one
seller. Follow [the lab guide](channel-concurrency-lab.md) and
[the block protocol decision](adr/0108-interleaved-block-approvals.md). Keep the
default sequential path available. A check applies only to the stated scope. It
grants no authority to deploy or move money.

## How to update this file

- For each affected ID, preserve the original conditions, update the evidence
  and name the remaining work in the same change. Link the executable test. Use
  **Open** for a missing integration, **Partial** for a narrower proof and
  **Verified** with a checked box only after every assertion passes together.
  Reopen a case if the evidence regresses or its assumptions change.
- Use fresh temporary homes. For each linked TypeScript test run
  `node --import tsx --test <file>` from the root. Apply the lab prerequisites
  for native engines, validator and Electron. Use the named test or fixture to
  locate the assertions. Inspect skipped and cancelled cases separately. A
  missing prerequisite leaves that evidence unverified.
- Use explicit barriers for event ordering and timeouts only to bound hangs.
  Compare public observations against an independent ledger. Across an open
  channel, settled ≤ signed ≤ deposit and signed plus outstanding holds ≤
  deposit. A timeout alone never proves a zero charge. Apply
  [seller-scoped uncertainty](adr/0050-payment-in-doubt-blocks-one-seller.md).
- Run `pnpm channels:check` before committing. For a branch comparison use
  `CHANNEL_BASE_SHA=$(git merge-base HEAD origin/develop) pnpm channels:check`.
  The check validates IDs, evidence links, status and changed case text.
  Reviewers must still check relevance, every affected case and the actual
  results. Add new implementation paths to the guard when extending scope. Keep
  test counts, environment versions and run logs in the handoff.

## Delivery phases and finding register

A verified case covers only its stated assertions. Complete a phase only after
its cases and exit criteria pass and every finding in that phase has evidence of
resolution. Record a new finding immediately with the next permanent ID, phase,
status, case and impact. Never erase a row or count a narrower test as closure.
Reopen the phase on regression. Run `pnpm channels:check` with each change. The
checker validates structure and dependencies. Reviewers assess the evidence.
Keep money and deployment disabled throughout local validation.

### Phase 1 — Active

Concurrency requires C01–C07 and F03–F05. Drive a single signed channel from the
application through the seller, from cold and warm starts. Exercise 2, 8, 16,
32, 128 and 500 simultaneous calls, bounded overflow, slow and fast consumers,
independent cancellation, compaction, restart and exact balances. Record
p50/p95/p99, memory, engine concurrency and queue depth under sustained load.
Exercise Ollama, llama.cpp and vLLM. Distinguish an admitted request, a journal
hold, a stream and a running generation. A result at one layer cannot close
another layer's finding.

### Phase 2 — Waiting

Financial integrity requires F01, F02, F06, F07 and R01–R05. Verify recharge,
expiry, reconciliation, ownership and persistence faults against an independent
ledger. Require the cross-case randomized and crash matrix below.

### Phase 3 — Waiting

Transport and engine compatibility requires T01–T03. Use released binaries, both
production transports and real model-specific meters. Include recovery across
transport changes, long context, tools and cancellation.

### Phase 4 — Waiting

The managed gateway requires G01–G04. Drive independent accounts through the
Worker, shared buyer, durable receipts, credits, BYOK and metrics. Reconcile
every charge and show isolation under failures before any rollout decision.

| ID   | Phase | Status   | Case | Finding and remaining proof                                                                                                                                                                                                          |
| ---- | ----- | -------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| H01  | 1     | Resolved | C02  | Cold callers used to receive BUSY. One deposit now serves distinct queued calls.                                                                                                                                                     |
| H02  | 1     | Resolved | C02  | Signed dispatch wakes the next waiter before output. Three bursts of four pass with immediate and absent callbacks.                                                                                                                  |
| H03  | 1     | Resolved | C02  | Router tracks four concurrent paid owners. CLI completes four calls after restart. Electron uses the same profile.                                                                                                                   |
| H04  | 1     | Resolved | C03  | The explicit generation setting now accepts 1 through 500 independently of the 16-session cap.                                                                                                                                       |
| H05  | 1     | Resolved | C03  | Cold and warm bursts each reached 500 processing slots and 500 matched terminal approvals on one deposit. Repeat with slow storage. Both pairs closed with exact refunds and zero holds.                                             |
| H06  | 1     | Resolved | F05  | Signed compaction preserves pending proof on restart. Full journals reject a new hold before writing.                                                                                                                                |
| H07  | 2     | Resolved | R05  | Compare cold and reused latency over repeated visibility grids. Use the nearest-rank tails as local observations only.                                                                                                               |
| H08  | 1     | Resolved | C05  | A saturated consumer leaves its sibling able to stream and settle.                                                                                                                                                                   |
| H09  | 1     | Resolved | C06  | A refusal before generation can read the sibling reservation without waiting for completion.                                                                                                                                         |
| H10  | 1     | Resolved | C06  | An inconsistent remaining balance cannot release an unsigned hold.                                                                                                                                                                   |
| H11  | 1     | Resolved | C07  | A hung engine keeps its own slot until exit. Other capacity remains usable.                                                                                                                                                          |
| H12  | 2     | Resolved | R02  | Measure from lost ACK and from proof restoration. A reopened buyer refuses new work until it recovers the same signature.                                                                                                            |
| H13  | 2     | Partial  | R01  | Unposted holds require review. Recover automatically only with durable proof.                                                                                                                                                        |
| H14  | 2     | Partial  | R03  | A live owner fences a stale restore and contenders. A rollback of all local evidence after shutdown needs an independent authority.                                                                                                  |
| H15  | 2     | Resolved | R04  | I/O errors and corruption fence progress. A failed telemetry sink leaves overlapping work and settlement intact.                                                                                                                     |
| H16  | 1     | Resolved | F03  | Identical live holds grant one dispatch. Matching START observers share the answer. Recovery never replays inference.                                                                                                                |
| H17  | 1     | Resolved | F04  | After renewal the old voucher fails against matching request terms and the new holds remain usable.                                                                                                                                  |
| H18  | 2     | Resolved | F06  | Only the budgeted recharger opts into shared windows. Wait for all acknowledgements and reuse one confirmed recharge.                                                                                                                |
| H19  | 2     | Resolved | F07  | Two local VM timelines cover expiry, signed prefixes, interrupted generation and forced withdrawal after grace.                                                                                                                      |
| H20  | 2     | Resolved | R05  | Drop both submission and OPEN responses. Visibility beyond 30 seconds recovers the original opening and reuses it.                                                                                                                   |
| H21  | 3     | Partial  | T01  | Sequential restart passed with both source versions. Packaged macOS CLI and Desktop utilities preserve active and pending journals both ways. Complete active use, restart and settlement on the supported systems.                  |
| H22  | 3     | Resolved | T02  | C04 now uses the production HTTP/2 peer and native Iroh listeners with one shared admission policy.                                                                                                                                  |
| H23  | 3     | Resolved | T02  | Automatic recovery follows the signed presence. An unavailable sole route stays unresolved. A permitted alternate reconciles the existing charge without replay.                                                                     |
| H24  | 3     | Partial  | T03  | Local CPU vLLM, Ollama and llama.cpp run. Add an external provider profile.                                                                                                                                                          |
| H25  | 3     | Resolved | T03  | Independent pinned Qwen3 tokenizers check both peers on local validator channels for concurrent text and sequential tools.                                                                                                           |
| H26  | 3     | Partial  | T03  | Qwen3 checks tools, truncation, long context and unsupported reasoning locally. Extend across all service profiles.                                                                                                                  |
| H27  | 4     | Resolved | G01  | Four keys race two balances on one paid channel. Revocation and per-key accounting survive overlap.                                                                                                                                  |
| H28  | 4     | Resolved | G02  | A lost reply and duplicate sweeps produce a single capture using the durable approval.                                                                                                                                               |
| H29  | 4     | Resolved | G03  | In the combined local Worker, free and BYOK calls leave both balances and the paid channel alone. H88 covers deployment.                                                                                                             |
| H30  | 4     | Resolved | G04  | Both account views, diagnostic canaries and missing cache counts are checked together.                                                                                                                                               |
| H31  | 1     | Partial  | C03  | Native bursts through 128 passed. Both engines reconciled 500 calls with forced and automatic targets. The two largest widths require lab-only rate budgets. Verify the real application with the configured seller limits.          |
| H32  | 1     | Resolved | F05  | Profile 500 approvals at 32 and 500 holds and measure an application FIFO at 33. H41 tracks the separate end-to-end deadline.                                                                                                        |
| H33  | 1     | Resolved | C03  | Bound the HTTP window by the verified width, byte caps and a rotating waiting key queue. Keep the legacy 16/32 limits.                                                                                                               |
| H34  | 1     | Resolved | C02  | A second hold hid ownership. Require the pool marker and every live request to belong to this process.                                                                                                                               |
| H35  | 1     | Resolved | C02  | A reservation could race an ACK. Serialize seller writes and wait for the live buyer ACK before reserving.                                                                                                                           |
| H36  | 1     | Resolved | C03  | Long identifiers could exhaust the key ledger during binding. Reserve space for digests before admitting a hold.                                                                                                                     |
| H37  | 1     | Resolved | C02  | The 128-waiter ceiling truncated wide openings. Allow up to 499 callers behind one opener without granting them execution.                                                                                                           |
| H38  | 2     | Resolved | R04  | After a failed voucher publication, a poisoned handle could ask for another signature. Check ownership and writability before signing.                                                                                               |
| H39  | 1     | Resolved | F05  | Reverse drain could discard the newest voucher or overflow before another reservation. Compact terminal entries in acceptance order.                                                                                                 |
| H40  | 1     | Resolved | F03  | A second EXECUTE could replace the original cancellation handle. Reject it before registering work.                                                                                                                                  |
| H41  | 1     | Resolved | C03  | Both bursts at 2, 8, 16, 32, 128 and 500 met the 30-second quote deadline on normal and delayed journals. Minimum reservation margin was 9,179 ms in the matrix and 5,509 ms in the first 500-wide repeat.                           |
| H42  | 4     | Resolved | G03  | A unique operation per owner and key reserves provider dispatch before any BYOK request. Retries return the original ID during retention.                                                                                            |
| H43  | 1     | Resolved | F05  | Keep the acknowledged bill through slow terminal delivery even if its journal entry folds before the caller returns.                                                                                                                 |
| H44  | 1     | Resolved | F03  | Both peers derive the starting balance from the first signed charge. A sibling can finish before that charge without suppressing the receipt.                                                                                        |
| H45  | 1     | Resolved | F03  | A contiguous v2 receipt cannot cover separated charges. Both peers now sign one v3 receipt with the gaps excluded. Verify fee deltas, retry and collector compatibility.                                                             |
| H46  | 3     | Resolved | T03  | Reject callable tools before funding a block-only profile. The sequential tool path stays available.                                                                                                                                 |
| H47  | 3     | Resolved | T02  | Both production adapters negotiate session/7. Pin the live destination and verify a signed checkpoint after switching routes in either direction.                                                                                    |
| H48  | 4     | Resolved | G02  | The delegated buyer supports preflight, conditional execution and a receipt-only lookup on one managed route.                                                                                                                        |
| H49  | 4     | Resolved | G01  | Two explicit native slots reach a shared negotiated window under account limits. The default remains one.                                                                                                                            |
| H50  | 4     | Resolved | G04  | Local migrations, per-request counts, coverage and the Activity UI distinguish zero, positive and unknown cache input.                                                                                                               |
| H51  | 1     | Resolved | C06  | Two cancellation hooks discarded the new reservation grant. Type their return values and check cancellation on both sides.                                                                                                           |
| H52  | 2     | Resolved | F06  | A window endpoint omitted the top-up protocol. Production and the CLI fixture now share one protocol list and negotiate native recharges.                                                                                            |
| H53  | 1     | Resolved | F05  | Compacted concurrent bills preserve the reservation base and signed total. A missing historical point cannot prove the charge for that reference.                                                                                    |
| H54  | 1     | Resolved | F05  | Reserve checkpoint, bill and closing space before concurrent admission. Check both whole requests and block streams on both peers at 512 KiB.                                                                                        |
| H55  | 1     | Resolved | C03  | Separate funded launches completed 8/8, 16/16 and 32/32 on native Iroh with both engines. Control, slot and execution rate limits remain independent.                                                                                |
| H56  | 1     | Resolved | C03  | The first fragment dropped from 65 to 9 tokens at widths through 128. Preserve uniform targets for sequential or wider channels and explicit overrides. See H58 and H62.                                                             |
| H57  | 1     | Resolved | F05  | The 33rd reservation and warm opening now fit the signed window on the same writer. Cold opens and ordinary management retain the 32-operation cap.                                                                                  |
| H58  | 1     | Open     | C03  | A smaller first block can cost another approval. At 32, first-text p95 regressed on Ollama and median completion regressed on llama.cpp.                                                                                             |
| H59  | 1     | Resolved | F05  | A full window can reopen and release 33 signed prefixes or eligible declines alongside 32 ordinary operations. Unknown or uncertain requests remain guarded.                                                                         |
| H60  | 1     | Resolved | C03  | Overload could leave different holds on each side. Exact release proof removes three refused siblings while the fourth stays live. Reopen the same journal and verify every charge before reuse.                                     |
| H61  | 1     | Resolved | C03  | Closed streams did not immediately return all QUIC stream credits. A native barrier now admits 500 streams without waiting for a sibling response, while the application refuses slot 501.                                           |
| H62  | 1     | Resolved | C03  | Both first targets completed 500 calls per engine. The automatic policy completed 1,000 mixed calls each with all per-request proofs, exact refunds and at least 4,890 ms left. H87 tracks terminal waits.                           |
| H63  | 1     | Resolved | C03  | The earlier 226 generic failures remain unattributed. Per-attempt diagnostics distinguish model, stream and writer failures on both engines. After restart each test channel settled 1,376 and refunded 998,624.                     |
| H64  | 1     | Resolved | C03  | Both 500-wide repeats on both engines lowered median first text and completion. Immutable siblings and grouped holds keep all five durable steps. Verify IDs, restart and settlement separately.                                     |
| H65  | 1     | Resolved | C03  | After an earlier 84 direct failures, Ollama completed two 500-wide controls under unchanged deadlines. Engine errors are counted separately. This is a local control for the benchmark.                                              |
| H66  | 1     | Resolved | C03  | Recover a terminal signature missing at the seller against the accepted prefix. A 500-hold interruption reproduced the eight-unit split. Restart and reconcile all 501 charges on that deposit.                                      |
| H67  | 1     | Resolved | C02  | The buyer could return busy immediately on a full warm window or queue a mismatched window. Check bounded FIFO dispatch, cancellation, expiry and another seller independently.                                                      |
| H68  | 1     | Resolved | C03  | Recovery of a stopped request could send STOP to another active request before checking its identity. Require request-specific proof and continued generation on every sibling.                                                      |
| H69  | 1     | Resolved | C03  | When two signed prefixes interleave, a confirmed final refund can still leave the channel marked recoverable. Check inspection, archival proof and charge attribution across both roles.                                             |
| H70  | 1     | Resolved | C03  | A zero-charge request could inherit an interrupted-payment warning from another request on the same channel. Verify the specific paid prefix, including after slot reuse and archive.                                                |
| H71  | 1     | Resolved | C03  | Channel reservations and delegated-key reservations can drift apart after pre-send cancellation or an interrupted refusal. Require evidence for this execution before returning its key budget.                                      |
| H72  | 1     | Resolved | C03  | Sequential seller checks could outlive a valid chain read. Bound overlap to a group and check freshness again before applying each row. A simulated expiry admits neither sibling.                                                   |
| H73  | 1     | Resolved | F01  | A failed publication hid an earlier budget rejection. Preserve LIMIT or BINDING for that request and return UNAVAILABLE for the unpublished grant. Neither consumes funds.                                                           |
| H74  | 1     | Resolved | C03  | Reading the clock twice could make a test offer exceed 30 seconds before signing. Use a single issue time per quote and check successive quotes with an advancing clock.                                                             |
| H75  | 1     | Resolved | F01  | The mixed refusal test could observe a seller rejection too late while awaiting the buyer. Attach both result handlers at dispatch and verify every grant and refusal.                                                               |
| H76  | 4     | Resolved | G02  | When the account disappeared, the managed buyer could mistake a conservative spending estimate for a confirmed payment. Reject unproven closure before recording a receipt. Require proof on recovery.                               |
| H77  | 1     | Resolved | C03  | One stalled pre-dispatch child could strand later requests despite free slots. Drain queued starts up to negotiated capacity and the preparation bound. Retain one opener and deny overflow.                                         |
| H78  | 1     | Resolved | C03  | Aggregate signatures could mask duplicate or swapped charges in the lab. Match each terminal to the independently recounted response by request ID across both rounds.                                                               |
| H79  | 1     | Resolved | C03  | A late arrival could start a seventeenth preparation after the queue emptied. Check the same limit on both entry paths. The other seller can still finish while the late caller waits.                                               |
| H80  | 1     | Resolved | C03  | The transport copied the rolling observer too early. Forward calls to the installed hook and validate timestamps outside the payment path. Both engines then completed the full load. H82 tracks the expired margin.                 |
| H81  | 1     | Resolved | C03  | A recovered stop could mask a failed checkpoint. A pre-prefix decline stays in exchange. After a signed prefix a failed write keeps the writer phase and both journals retain 32 units.                                              |
| H82  | 1     | Resolved | C03  | Recheck the offer as the seller starts a reservation. The exact expiry test refuses it. The two rolling workloads retained at least 19,949 and 13,125 ms of offer lifetime across 1,000 calls each.                                  |
| H83  | 1     | Resolved | C03  | The lab omitted the directory window and then limited four calls to two transport places. Apply the negotiated window and seller limits. Both engines ran all four calls plus the next request on the same deposit.                  |
| H84  | 1     | Resolved | C03  | Nine responses timed out with 95 approved tokens under simple arrival order. Both final workloads completed within the original request budgets after scheduling the waiting requests by deadline.                                   |
| H85  | 1     | Resolved | C03  | Delaying a prefix beyond the adapter idle budget produced a confirmed timeout on both engines. Each kept 760, accepted the next call and returned 998,864. Live callbacks now get a conservative priority.                           |
| H86  | 1     | Resolved | C03  | An unrelated model error passed the status and phase checks but failed the injection count. Both engines now confirm exactly one deliberate failure per boundary.                                                                    |
| H87  | 1     | Open     | C03  | Up to 499 finished generations waited for final acceptance at width 500. The worst call had 4,890 ms left. Measure sustainable admission and terminal queueing under application limits with H31.                                    |
| H88  | 4     | Open     | G03  | Verify the intended installation with two live accounts. A free offer requires zero input, output and maximum charge. A promotion instead needs an authorized issuer, buyer and eligible model, even when no offer is free.          |
| H89  | 4     | Resolved | G02  | Protect the 128 retained native approvals with admission by seller across aliases, including out-of-order captures. Requires one dedicated ledger per seller and one database. Missing historical evidence still requires review.    |
| H90  | 3     | Partial  | T03  | Sequential checkpoints delay first text on CPU. All three local approval profiles settle equally. Measure Qwen3.6 with final approval on the actual seller GPU before promising latency.                                             |
| H91  | 4     | Resolved | G03  | A disconnect before the next stream read could discard cancellation accounting. The Worker retains the write and releases the shared slot.                                                                                           |
| H92  | 4     | Resolved | G03  | Validate signed seller eligibility independently of free pricing. Refuse a result above the local campaign hold even if the consumer ceiling permits it.                                                                             |
| H93  | 3     | Resolved | T01  | The lab previously injected a window. Seller configuration now negotiates signed terms while serving whole, sequential and concurrent sessions on the same Iroh endpoint.                                                            |
| H94  | 2     | Resolved | F03  | Rounding a seller estimate over a full answer could differ by one unit across overlapping checkpoints. Sum changes in the seller share and keep incomplete estimates unknown.                                                        |
| H95  | 3     | Resolved | T01  | Existing /4 and /6 sessions suppress only automatic window upgrades. A saved /7 session requires a matching signed width before admission.                                                                                           |
| H96  | 4     | Resolved | G03  | The installer required a free listing even for a campaign-only pool. Each slot can instead specify a pinned buyer and an eligible promotion. The Worker still requires a configured issuer.                                          |
| H97  | 1     | Resolved | C02  | A stream ending during authorization could lose its negotiated capacity and return BUSY to admitted peers. Both completion orders keep their slots. Four CLI calls after restart reused the deposit on Ollama.                       |
| H98  | 2     | Resolved | R01  | A local hold alone did not identify the intended crash point. Require matching unsigned reservations after the first real engine bytes and before delivery. Unknown holds without an exact release proof stay pending.               |
| H99  | 3     | Resolved | T01  | A closed channel incorrectly pinned the next profile. Check the same pair at widths 1, 4, 2 and 1, with verified closure, preserved history and one deposit per generation. Changing a live channel remains forbidden.               |
| H100 | 4     | Resolved | G02  | A client disconnect with unread stream data could leave an active request. Finalize it across buyer types, await any capture already in progress and retain unverified exposure until its receipt or deadline.                       |
| H101 | 1     | Resolved | C06  | A refusal or timeout could release a hold despite an inconsistent sibling balance. Check the proof against the durable balance inside the release operation.                                                                         |
| H102 | 2     | Resolved | F06  | The Iroh recharge fixture omitted the open-channel notification. Verify replenishment with the same eligibility signals as the runtime.                                                                                              |
| H103 | 4     | Resolved | G03  | Renewing test seller readiness left the old signed listing to expire. Verify a stable listing before renewal and a fresh catalog and presence after expiry.                                                                          |
| H104 | 2     | Resolved | R01  | Recovery discarded the seller balance after checking the release digest. Recheck remaining holds inside the journal operation before releasing a reservation.                                                                        |
| H105 | 3     | Resolved | T01  | A new seller module broke the node kit freeze. Validate profile changes in existing session modules and check the frozen inventory before handoff.                                                                                   |
| H106 | 1     | Resolved | C02  | Cancelling the opening request hid a live sibling from the channel owner check. Track each active request until its own release.                                                                                                     |
| H107 | 1     | Resolved | C02  | A late ownership update and a transient channel read could make a shared channel appear uncertain. Bound the wait and keep foreign requests blocked.                                                                                 |
| H108 | 3     | Resolved | T02  | An authenticated second stream could arrive before the HTTP/2 listener read the first. Bound the inbox by the granted stream window and reject only excess work.                                                                     |
| H109 | 3     | Resolved | T02  | The HTTPS diagnostic used the wrong home after integration. Check the configured home, validate TLS separately from relay health and redact the certificate paths.                                                                   |
| H110 | 4     | Resolved | G03  | The hosted catalog could miss a pinned HTTPS seller beyond the first page. Follow signed pages with one deadline, matching the node and requiring its policy for promotions.                                                         |
| H111 | 4     | Resolved | G03  | A 500 ms receipt deadline could expire during a slow disk flush. Keep the background store alive for at least the buyer exchange budget. Verify the saved signature, failure counts and bounded work with delayed and stalled disks. |
| H112 | 4     | Resolved | G03  | A test index omitted the automatic transport and returned HTTP 503 before discovery. With the correct route contract, two simulated accounts shared a buyer for nine CPU vLLM generations. Only two promotional calls spent credit.  |
| H113 | 3     | Resolved | T01  | The desktop CommonJS bundle lost the module location needed to load Iroh. Resolve the binding from the bundle file. Keep HTTPS independent of the optional dependency.                                                               |
| H114 | 3     | Resolved | T03  | The desktop driver could click a neighboring control before a paid selection was saved. Wait for the billing state and hit-test the row. Auto and Cheapest each reached A, B, C and A with one deposit and verified balances.        |
| H115 | 3     | Resolved | T03  | One CPU thread exhausted the test budget during the baseline. Use three threads and the lab deadline. Each profile completed direct and channel samples with exact settlement.                                                       |
| H116 | 1     | Resolved | C01  | Overlapping validator fixtures could query the wrong ledger after a long direct run. Serialize startup and refuse occupied local RPC ports before setup. Keep the existing listener untouched and repeat with a fresh ledger.        |
| H117 | 4     | Resolved | G04  | Responses could treat a transport terminator as completion or return incomplete tool calls. Require an explicit matching finish reason for text, truncation and tools.                                                               |
| H118 | 4     | Resolved | G04  | Unindexed streaming arguments could join the wrong function. Require the tool index on each fragment. Only complete JSON calls use array order.                                                                                      |
| H119 | 4     | Resolved | G01  | A delivery conversion failure left a verified charge on hold. Capture once, record the error and usage, then admit a second account. Invalid approval still needs review.                                                            |
| H120 | 4     | Resolved | G04  | A streaming client could receive JSON from a buffered provider. Convert a complete reply to the requested events without a second dispatch.                                                                                          |
| H121 | 1     | Resolved | C03  | A model with two slots but no global override got one transport slot. Pass the derived seller capacity to both listeners and retain the negotiated and transport bounds.                                                             |
| H122 | 3     | Resolved | T02  | A failed listener could remain bound after withdrawal. Close it once, keep its sibling live and await every close before reporting cleanup failure.                                                                                  |
| H123 | 1     | Resolved | C02  | A request waiting at cold start missed the confirmed paid window. Notify local waiters for that seller on dispatch without replacing the active owner.                                                                               |
| H124 | 1     | Resolved | C02  | An initial HTTP queue could remain at two callers after a wider negotiation. Recheck its fair queue at paid dispatch and keep key, account and byte limits.                                                                          |
| H125 | 3     | Resolved | T03  | Qwen3 could give no usable answer within a short text budget. Explicitly disable thinking on the local llama.cpp and vLLM fixtures and test visible output.                                                                          |
| H126 | 3     | Resolved | T02  | A local Iroh fixture omitted the negotiated window protocol. Bind the production protocol set and check the actual route so dual fallback cannot mask a missing protocol.                                                            |
| H127 | 4     | Resolved | G04  | Managed Chat Completions rejected Pi text parts before admission. Pass ordered strict text arrays. Refuse mixed or malformed inputs before dispatch or reservation.                                                                  |
| H128 | 4     | Resolved | G04  | A tiny test offer cannot admit large client instructions or output requests. Use a 32,768-token context and advertise 4,096 output tokens for the local coding check. Keep seller limits in force.                                   |
| H129 | 1     | Resolved | C02  | Checklist enforcement missed the client harness, queue cancellation, model routes and the native protocol fixture. Require related evidence and test each path.                                                                      |
| H130 | 1     | Resolved | C02  | A paid dispatch woke a free model on the same seller without the exclusive turn it needed. Requote after the active owners leave, honor cancellation and keep the original wait deadline.                                            |
| H131 | 1     | Resolved | C02  | A free quote refreshed on a pinned reroute could lose its zero price ceiling. Keep the seller's authorized ceiling across the wait and refuse a paid replacement by default.                                                         |
| H132 | 3     | Resolved | T02  | A dual seller could report a startup cleanup failure before the other listener finished closing. Await both and preserve the failure.                                                                                                |
| H133 | 3     | Resolved | T03  | A custom llama.cpp offer could remain pending with Qwen3 and a short startup prompt. Configure the template switch in the local fixture and check it with Qwen2.5 and Qwen3.                                                         |
| H134 | 1     | Resolved | C02  | An unpinned reroute or a remote busy retry could restore a paid ceiling after a free quote. Keep the zero limit for the request across all retries unless the buyer permits a higher price.                                          |
| H135 | 2     | Resolved | R01  | An interrupted first journal write could stop either role from restarting. Recover only the matching temporary link under the store lock and carry the negotiated width into the buyer journal.                                      |
| H136 | 4     | Resolved | G04  | Open signups could lose consented attribution while a configured allowlist matched invited users. Require the exact GitHub identity and active consent on both paths.                                                                |
| H137 | 4     | Resolved | G04  | Stream finalization could lose an observed cache count and equal-price changes could evade settlement comparison. Match authoritative rates and observed subsets independently of amount.                                            |
| H138 | 4     | Resolved | G01  | Zero captures could inflate paying accounts and mixed invoices could fail reconciliation. Verify the whole invoice and each ceiling, then reconcile only positive lines.                                                             |
| H139 | 4     | Resolved | G02  | A confirmed non-dispatch could leave a native hold pending after restart. Persist the bound release atomically and check the original terms on both readers before release.                                                          |
| H140 | 4     | Resolved | G03  | The local Worker test expected the previous bundle name. Resolve the configured entry and verify the bundled Worker against the migrated D1 fixtures.                                                                                |
| H141 | 4     | Resolved | G01  | A 200-call loopback fixture could stall on socket admission. Limit pending connection attempts and still require all 200 executions to overlap before releasing the barrier.                                                         |
| H142 | 4     | Resolved | G04  | The private audit treated a single channel as a single execution lane. Keep the one-slot default and verify a declared concurrent limit separately from complete signed coverage.                                                    |
| H143 | 4     | Resolved | G04  | A GitHub identity with public and invited records could distort a cohort at a page boundary. Exclude ambiguous identities before pagination and apply the minimum to the eligible population.                                        |
| H144 | 4     | Resolved | G01  | A zero-cost owner could unlock financial reports for nine payers. Require positive matched amounts and flag one-sided evidence in both directions.                                                                                   |
| H145 | 4     | Resolved | G02  | Verified native usage could lose its receipt after a failed final delivery. Bind the complete reveal to the original reservation and retain a minimal completion on a successful durable write.                                      |
| H146 | 4     | Resolved | G04  | Merchant restart lost the measured cache subset on cancelled streams. Store the optional bounded count with the observed usage, preserving unknowns and the original approval.                                                       |
| H147 | 4     | Resolved | G02  | The combined terminal and interval handlers lost access to the receipt setting. Type-check the integrated buyer and exercise both managed failures and split receipts together.                                                      |
| H148 | 1     | Resolved | C02  | A slow ownership check held a streaming consumer past the transport deadline. Pause the test engine before completion and require both consumers to drain every fragment. Keep the transport deadline intact.                        |
| H149 | 4     | Resolved | G03  | The HTTPS-only connector command used a working-directory-relative path that failed the repository link check. Link the tracked script, show the working directory and verify the build without Iroh.                                |
| H150 | 1     | Resolved | C03  | The buyer retained 1,200 units after a simultaneous engine refusal and sibling approvals. Refresh the named proofs, check exact balances and publish concurrent releases atomically.                                                 |
| H151 | 2     | Resolved | F02  | After a close began and the control read failed, a restored buyer could use stale grouped proofs to release local holds. Require an open buyer inside the same write.                                                                |
| H152 | 1     | Resolved | C03  | A new role-specific helper broke the node kit freeze. Keep proof refresh and grouped acknowledgement in the existing seller proof module and repeat the decline cases.                                                               |
| H153 | 4     | Resolved | G02  | A timeout after a proven zero-use refusal could strand a hold. Keep only the original bound proof across restart and reject a different request, channel or expiry.                                                                  |
| H154 | 4     | Resolved | G02  | A cancelled JSON delivery during capture counted as successful. Preserve one verified charge and record the cancellation in all three API formats.                                                                                   |
| H155 | 4     | Resolved | G03  | Native connectors could share secret masking across unrelated accounts. Negotiate a private scope, keep API keys and Playground separate and bound retained histories.                                                               |
| H156 | 4     | Resolved | G04  | BYOK conversion could count unmatched managed captures. Require a positive charge tied to the same reservation and approval. Exclude unrelated events and replay.                                                                    |
| H157 | 4     | Resolved | G04  | A final usage trailer could erase earlier cache and reasoning details. Retain omitted details only for matching totals. Distinguish explicit zero, missing and invalid reports.                                                      |
| H158 | 4     | Resolved | G04  | An open detail panel could show a stale hold when its row left a filter. Refresh by request ID and clear details for a record outside the available history.                                                                         |
| H159 | 4     | Resolved | G03  | A campaign-only catalog could promise a free trial. Display welcome credit requirements without offering a price-zero route.                                                                                                         |
| H160 | 4     | Resolved | G01  | The scale lab accepted partial deliveries and depended on the UTC day. Verify entire responses in memory and compare both days after a deliberate split and replay.                                                                  |
| H161 | 1     | Resolved | C03  | A failed engine launch could outlive a lab or mistake another service for its own. Verify an unused port and the child before accepting readiness, then await teardown.                                                              |
| H162 | 1     | Resolved | C03  | The rolling pressure case only exercised an increased lab rate. Verify a 32-call window inside the ordinary rate and report post-generation waiting separately.                                                                      |
| H163 | 4     | Resolved | G04  | Reporting guides omitted migration tails and conflated signed public receipts with Analytics consent. Verify all required files and both independent data flows.                                                                     |
| H164 | 2     | Resolved | R01  | The child process lost its parent’s observation of the deposit. Validate the original opening before restart and bind its proof to that channel, amount and transaction.                                                             |
| H165 | 4     | Resolved | G04  | Removing the last finding could preserve a continuous sequence and pass. Compare every previous finding ID with the proposed checklist.                                                                                              |
| H166 | 4     | Resolved | G03  | A lockfile merge removed the socket package used by the hosted buyer. Verify its direct resolution, install with the frozen lockfile in a clean checkout and exercise the local bridge.                                              |
| H167 | 1     | Resolved | C03  | A missing second admission could leave the refusal fixture waiting after a timeout. Abort the wait when the harness cancels. Keep real reservation release tied to the signed proof.                                                 |
| H168 | 3     | Resolved | T03  | The local seller rehearsal checked a per-call limit and closed without reloading the receipts. Bound all seven approvals together and verify the recovered pairs, journals and final balance.                                        |
| H169 | 4     | Resolved | G03  | Two promotional charges could be swapped in the lab comparison. Match each measured amount to its own claim and reservation.                                                                                                         |
| H170 | 4     | Resolved | G03  | The invited lab delayed reading the faster response until the other owner finished. Start each read at arrival and verify both completion orders.                                                                                    |
| H171 | 4     | Resolved | G03  | The shared masking layer lost the history of refused commands on upgrade. Keep it with its account, key and conversation, including scope eviction.                                                                                  |
| H172 | 4     | Resolved | G03  | The guide overstated the history comparison. Test both languages against the last user message or tool result, including assistant text before the call.                                                                             |
| H173 | 1     | Resolved | C03  | Direct Ollama used 2,048 context tokens while the seller used 8,192. Pin the same context, alternate twenty warm pairs equally and repeat every route before comparing latency.                                                      |
| H174 | 1     | Resolved | C03  | The route benchmark counted only the last 30 ledger entries. Match each response to a distinct capture, its resolved call and the signed amount before reporting the full series.                                                    |
| H175 | 1     | Resolved | C03  | Fault injection left the engine alive. An owned llama.cpp exit during two streams kept both signed prefixes. Reuse and settle the same channel after restart.                                                                        |
| H176 | 1     | Resolved | C02  | The cold validator fixture omitted the signed window. Match all 100 quotes and the stored channel to the two-slot seller. One deposit serves all three surviving calls.                                                              |
| H177 | 3     | Resolved | T01  | The release matrix omitted beta 22. Pin both release sources, cross all nine buyer and seller pairs and check the public macOS readers separately from the locally packaged candidate.                                               |
| H178 | 4     | Resolved | G03  | Enabling a wallet-free pool required public signup. The invited mode serves web invitees only, preserves their workspaces and rechecks access for sessions and keys.                                                                 |
| H179 | 4     | Resolved | G03  | The private checklist required a device code for web invitations and assumed funding was always recorded. Test both sign-in paths and keep dedicated native usage unclassified.                                                      |
| H180 | 4     | Resolved | G03  | An idle shared free stream could retain a disconnected client’s slot. Enable the incoming request signal, write idle SSE comments when there is room and verify buyer cancellation and independent Activity.                         |
| H181 | 4     | Resolved | G03  | A pinned free seller at capacity appeared offline. Preserve a confirmed busy signal as 429 before or during admission and keep unmatched or unreachable sellers unavailable.                                                         |
| H182 | 4     | Resolved | G03  | A legacy index could pass the upgrade preflight. Require an exact migration prefix before enabling the operator.                                                                                                                     |
| H183 | 4     | Resolved | G03  | An unusable campaign signing key could admit a new account with no usable offers. Validate the key before campaign admission and preserve an independent free path.                                                                  |
| H184 | 4     | Resolved | G03  | Two account lookups could compete for one buyer's catalog. Share overlapping reads only within the same authenticated connection, never chat requests or claims.                                                                     |
| H185 | 3     | Resolved | F03  | Strict hosted streams could reuse partial metering. Require the final counts before issuing a bill and discard stale cache and reasoning details.                                                                                    |
| H186 | 3     | Resolved | F03  | Subtracting only the treasury fee assigned a rounding atom to the seller. Use the increase in the seller share for each owned interval.                                                                                              |
| H187 | 1     | Resolved | C03  | Long comparisons can include the engine's periodic readiness call. Separate private probes from user generations, then reconcile every request and balance.                                                                          |
| H188 | 3     | Resolved | T01  | A mixed-version lab shared a settlement observer between builds and sampled readiness after admission. Use the peer's own observer and sample readiness before each restart.                                                         |
| H189 | 4     | Resolved | G03  | Browser consent tests assumed the device allowed collection. Exercise blocked and allowed settings separately and verify that withdrawal stays available.                                                                            |
| H190 | 4     | Resolved | G03  | A text value in place of a campaign service could enable signup. Require a callable service and keep valid free supply.                                                                                                              |
| H191 | 4     | Resolved | G03  | The isolated campaign command dropped the browser flag. Forward the access and browser modes and run both confirmation paths.                                                                                                        |
| H192 | 4     | Resolved | G03  | A campaign test assumed a missing read was a measured zero. Verify read and input totals and coverage per key.                                                                                                                       |
| H193 | 3     | Resolved | T02  | An Iroh listener could announce another address between fixture calls. Use a single resolved address set for the test and retain rejection of a changed route.                                                                       |
| H194 | 1     | Resolved | C02  | When a sent request became uncertain during a second key's authorization, the unsent request kept its hold. Release that authorization before execution and keep the first hold for review.                                          |
| H195 | 4     | Resolved | G01  | Changes to the merchant batch, journal bounds, receipt parser or signed window could pass without updated evidence. Require a matching checklist update for each path.                                                               |
| H196 | 3     | Resolved | T01  | Pin the v7 ALPN, option ordering, request digest and signed width independently of the implementation constants. Keep the shared v6 block vectors unchanged.                                                                         |
| H197 | 3     | Resolved | T01  | Desktop Iroh and journey bundle tests imported the definition of the CommonJS build from a private path. Load the same definition through an explicit desktop package export.                                                        |
| H198 | 3     | Resolved | T01  | Seller rate parsing pulled Node networking into the browser bundle. Keep exact conversion separate from the TOML reader and verify the spending control and streaming chat in a browser.                                             |
| H199 | 1     | Resolved | C06  | Advertising Stop on the native fixture turned an interrupted stream into a coordinated finish. Test both negotiated outcomes and retain every settlement, replay and seller isolation assertion.                                     |
| H200 | 3     | Resolved | T01  | The desktop journey could target a similarly named model or miss the last refund when Billing hid its action column. Match the enabled action by exact model and check every returned row.                                           |
| H201 | 3     | Resolved | T01  | A covered control could receive a click at the overlay coordinates. Verify that the pointer reaches the target before sending input, including Stop.                                                                                 |
| H202 | 3     | Resolved | T01  | Local HTTP diagnostics lost the selection code for a refused turn. Preserve only recognized codes and exclude the seller, refusal detail and retry deadline.                                                                         |
| H203 | 3     | Resolved | T01  | Selecting a seller while its owner close was still pending could race a fresh quote. Skip preparation and wait only for a live question to that seller.                                                                              |
| H204 | 3     | Resolved | T01  | The journey could assume Stop was clicked after the control moved. Check its position after moving the pointer and confirm one trusted click on the intended control.                                                                |
| H205 | 4     | Resolved | G03  | The Worker restart test could pass without measuring any cache reads. Negotiate reporting after restart and match a positive count to vLLM, Activity and the recovered approval at ordinary rates.                                   |
| H206 | 4     | Resolved | G03  | The workerd client sent an invalid capacity header for one native slot. Omit it for a single slot and require a successful WebSocket upgrade with both tariffs.                                                                      |
| H207 | 4     | Resolved | G03  | A matching channel total could hide a misattributed charge. Bind each managed ID to its signed execution, compare both journals and reject swapped owners.                                                                           |
| H208 | 3     | Resolved | T01  | The first closed listing records when the buyer observed settlement. Check the timestamp before taking a copy, then require stable timestamps and unchanged journals through both readers.                                           |
| H209 | 1     | Resolved | C01  | Two local validators could target the same RPC. Isolate the second port range and fail before any RPC if either range is busy.                                                                                                       |
| H210 | 4     | Resolved | G03  | Cleanup after an early browser exit assumed a public workspace. Use the signed-in workspace and require the temporary key to return 401 even when the invited flow exits early.                                                      |
| H211 | 4     | Resolved | G03  | Assigning a different engine to each tariff could hide a pricing failure. Exchange the rates and independently recompute each charge and approval from measured usage.                                                               |
| H212 | 4     | Resolved | G03  | Browser cleanup started before the visit had finished. Await shutdown, verify revocation and require no remaining profile on early return and on error.                                                                              |
| H213 | 4     | Resolved | G03  | The rollout instructions omitted the Collector from the history count. Check all four databases by name and exercise preflight on the previous Collector history.                                                                    |
| H214 | 4     | Resolved | G03  | A browser profile could still report a nonempty directory after shutdown. Retry removal only for transient locks and verify that both profiles disappear before removing the test home.                                              |
| H215 | 4     | Resolved | G03  | A hidden or incomplete Playground reply could satisfy the browser check. Require visible text, final token usage and no error. Check the first Activity row before key creation.                                                     |
| H216 | 4     | Resolved | G04  | A translation link could match the locale check on a guide written in another language. Match the document language on the root element.                                                                                             |
| H217 | 4     | Resolved | G03  | The browser check accepted a repeated Activity ID in place of a missing request. Match each expected ID once, in any order.                                                                                                          |
| H218 | 3     | Resolved | T02  | A busy seller renewed its catalog during a wait. The buyer exhausted its polls on a superseded route and returned 503. Refresh the listing on the next poll for that seller and keep the original deadline.                          |
| H219 | 3     | Resolved | T01  | The draft journey compared balances while the deposit still showed as opening. Keep the single-send assertion and wait for the exact figures before the end-of-step checks.                                                          |

## Concurrency and cancellation

- [x] **C01** Verified.
      [Three native streams](../tests/lab/channel-local-blocks.ts) share one
      local validator opening over Iroh. Hold A inside Ollama at its first
      output. Pause C after an acknowledged prefix, finish and acknowledge B,
      then cancel C. Only A's maximum remains reserved on both peers before A
      resumes. Require three dispatches, one channel, zero final holds, the sum
      of three accepted bills before the recovery probe and a matching final
      close and refund. C starts second on llama.cpp or local vLLM and B runs
      third on llama.cpp. Check
      [visible output](../tests/lab/channel-engine-check.ts) under a 16-token
      limit with Qwen2.5 and Qwen3. The seller admits three operations under a
      signed window of 500. The word meter belongs to the lab. This checks
      profile compatibility on a local validator. Run both settlement schedules
      and reopen the buyer after a fourth request loses its ACK. This tests
      three live requests.
      [Validator cleanup](../tests/lab/channel-validator-cleanup.test.ts) checks
      a setup failure and preserves a sibling directory. The
      [port conflict test](../tests/lab/channel-validator-busy.ts) verifies both
      validator fixtures reject startup, RPC or WebSocket port conflicts without
      contacting a sibling process. For H209 cover all three guarded ports on
      the second ledger too. The
      [two-seller rehearsal](../tests/lab/managed-channel-rehearsal.ts) holds
      both validators concurrently. Require a different channel for each seller
      and the original balance on each after restart. Verify both schedules
      under
      [isolated temporary storage](channel-concurrency-lab.md#local-validator-and-real-inference).
      Wait for the validator to close before removing its ledger. Keep client
      state through recovery and release the test homes at file teardown.
- [x] **C02** Verified. Check [handoff](../tests/session-pool-handoff.test.ts)
      when the first answer completes during the authorization of three other
      requests. Repeat with two late arrivals. All four share the negotiated
      width and the same deposit. For H194, interrupt the first request while a
      second key reserves its allowance. Verify only the first reached the
      seller and remains on hold. Release the second allowance immediately and
      keep this seller under review. [Cold burst](../tests/channel-cold.test.ts)
      starts 100 distinct calls before awaiting the opener. Check exactly one
      durable intent, cancel its caller after deposit but before confirmation
      and cancel one waiter. The other 98 reserve in FIFO order and sign 7,840
      units in total. Reject duplicate IDs and overflow at 128 ordinary waiters.
      For a proposed width of 500, queue 499 behind one opening and reject
      request 501. Cancel all waiters and complete the opener on one deposit.
      The proposed width affects queue space only. Verify each signed quote and
      the actual channel before execution. An expired quote never reaches
      inference. A second seller can still work.
      [Validator contention](../tests/lab/channel-cold.ts) checks all 100 signed
      quotes against the two-slot seller. Hold the opening response after one
      deposit of 1,000,000. Verify the negotiated width in the buyer journal.
      Cancel 96 waiters and the opener. Three calls use one buyer and the same
      channel, charge 240 and return 999,760.
      [Opening recovery](../tests/batch-opening-recovery.test.ts) covers
      signature reuse. [Pool streams](../tests/session-pool-window.test.ts)
      require four simultaneously paused deliveries on a fresh or warm channel
      and a separate twelve-call burst with immediate consumers. For both
      immediate callbacks and no callback, repeat three rounds of four calls.
      Require every engine to enter before releasing any output, then check
      exact cumulative charges and one deposit.
      [Queued starts](../tests/session-pool-burst.test.ts) must fill available
      preparation places after the first dispatch without waiting for a sibling
      to finish its own reservation. Respect the negotiated width and leave half
      the pending-operation budget for other work.
      [Warm backpressure](../tests/session-pool-backpressure.test.ts) exercises
      the application's pool with two active calls. Check 128 waiting calls,
      immediate refusal of the next, slot reuse on cancellation, quote expiry, a
      mismatched window and progress on another seller. Preserve the low-level
      pool's immediate refusal unless the caller opts in.
      [Ownership](../tests/channel-ownership.test.ts) denies admission when only
      the root is known. Delay local recognition of a second request and fail
      the first status read. Admission resumes only after both requests are
      recognized and the channel is confirmed open. Hold the synthetic engine
      before final completion while both consumers keep reading. Require all
      fragments in order, no active request after both completions and one
      deposit. A separate slow reader must still respect the egress deadline.
      [Cancel the opener](../tests/session-pool-window.test.ts) and check that
      the pool still recognizes its live sibling without retaining the cancelled
      request. [Router](../tests/buyer-routing.test.ts) holds four paid owners
      and rejects a fifth. [Slot handoff](../tests/session-pool-handoff.test.ts)
      keeps an already authorized sibling admitted when its parent finishes
      first. [Applications](../tests/lab/channel-apps.ts) send four CLI requests
      after restart on the original deposit and a desktop chat under a four-slot
      profile. The desktop fixture exercises one chat. It does not establish
      four simultaneous UI chats.
      [Cold shared admission](../tests/seller-model-transport-capacity.test.ts)
      dispatches two keys on one account and four keys across two accounts. Hold
      each generation until every caller enters. Require a single opening, a
      capture per call and zero outstanding account holds. Check both waiting
      policies in the [router](../tests/buyer-routing.test.ts). The first
      dispatch wakes eligible waiters. A cold channel with no negotiated width
      remains exclusive. With
      [free and paid models](../tests/buyer-routing-mixed.test.ts) on one
      seller, let a second paid caller enter the confirmed window while a free
      caller waits for release. Ignore unrelated paid dispatches during that
      wait. Require one fresh quote, no implicit price increase and no leaked
      waiter on cancellation. Test both pinned wait and reroute policies, plus
      the original wait deadline. In automatic selection, exhaust the other
      sellers and resume the same offer. Repeat after a remote refusal before
      sending, including a raised ceiling. Require zero paid attempts by
      default. Accept a new free quote or an explicitly permitted higher price
      within the configured limits. The checklist guard covers queue
      cancellation, model routing, shared transport bindings and the client
      loopback harness.
- [ ] **C03** Partial. For H187, compare
      [normal user generations and private readiness calls](../tests/lab/gateway-route-context.test.ts)
      across [long routes](../tests/lab/gateway-route-benchmark.ts). Check 21
      routed generations per series with one opening and 2,079 approved units,
      while the seller renews. Require a positive private probe count in a
      [separate renewal series](managed-channel-lab.md#first-visible-text-and-model-changes)
      and confirm the same 2,121 micro-USD of Gateway captures.
      [Rolling pressure](../tests/lab/channel-pressure.ts) with
      `GYBLOS_LAB_PRESSURE_WIDTH=32` uses 96 requests at lengths 8, 32, 64 and
      96 under the normal rate limit. Require 62,208 signed units and another
      1,016 for warmup. Compare 936,776 returned with validator balances.
      [Profile checks](../tests/lab/channel-pressure-profile.test.ts) keep the
      500-call profile separate. Repeat with
      [paced arrivals](channel-concurrency-lab.md#h87-with-arrivals-spread-over-three-minutes)
      at 96 per minute. Check all 288 starts, measured concurrency, 187,640
      units including warmup and 812,360 returned. Report the peak backlog and
      terminal wait even when the financial assertions pass. Check
      [startup and teardown](../tests/lab/channel-engine-cleanup.test.ts) for
      interrupted launches, unavailable binaries and occupied ports. For H175,
      verify a [real engine exit](../tests/lab/channel-engine-restart.ts) while
      two calls are streaming. Compare both signed prefixes and all remaining
      reservations before reusing the channel after engine restart. One sample
      accepted 312 units per prefix and 376 after restart. The local validator
      returned 999,000 with no channel reservation left.
      [First visible text](../tests/lab/gateway-route-benchmark.ts) compares
      direct, buyer and managed streams over Iroh and HTTPS. Separate initial
      opening from twenty warm pairs. Check the
      [context and order](../tests/lab/gateway-route-context.test.ts) on both
      paths. Compare a sequential profile with a negotiated window of two at one
      outstanding call. The
      [timing checks](../tests/lab/channel-benchmark.test.ts) require visible
      text, an exact certified prefix, one generation per call and unchanged
      final approval. For the
      [separate native bursts](managed-channel-lab.md#first-visible-text-and-model-changes)
      compare direct and Iroh for both checkpoint profiles on the local
      validator. Both real engines reached 32 in-flight calls, approved 80,264
      units each and left no holds. Keep H58 open for completion regressions.
      [Seller bursts](../tests/lab/channel-capacity.ts) submit N+1 twice.
      Omission defaults to one for a single offer. At default, 1, 2, 8 and 16,
      hold N llama.cpp adapter calls in flight, reject overflow immediately and
      reuse all slots. The same parser accepts 32, 128, 200 and 500. Use the
      configured slots with a controlled engine at these widths.
      [CPU vLLM](../tests/lab/channel-vllm.ts) completes ten bursts of eight
      with overflow denied, percentile timing and sampled JS heap.
      [Model capacity](../tests/seller-model-transport-capacity.test.ts) starts
      the full seller with a two-slot offer and no global override. Require
      concurrent engine entries via Iroh, HTTPS and Auto on a dual seller.
      Verify the route, one funded channel and zero final reservations. The
      [real engine matrix](../tests/lab/gateway-engine-transports.ts) repeats
      the barrier with two accounts at negotiated widths of two or four.
      [Configuration](../tests/seller-limits.test.ts) rejects 501. These measure
      admission and adapter responses, not paid channel widths.
      [Slot model](../tests/lab/channel-concurrency.test.ts) covers monetary
      holds independently. [Paid capacity](../tests/seller-capacity.test.ts)
      distinguishes stream slots from control operations at 32, 128 and 500.
      [Beyond 32](../tests/lab/channel-width.ts) waits for 33 controlled
      generations before the first token, then checks 2,640 units on a single
      test deposit over loopback. Measure completion backlog and durable seller
      publications separately from engine time.
      [Local HTTP and keys](../tests/buyer-question-window.test.ts) check 20
      HTTP requests, a 500-turn scheduler, fairness when the next slot opens,
      independent byte ceilings, restart with 500 bound holds and safe refusal
      for long identifiers. Check the ledger separately from HTTP traffic.
      [Resident engines](../tests/lab/channel-resident.ts) measure engine gauges
      and signed terminal approvals separately. Require cold and warm overflow
      denial, exact balances and a single opening at each tested width. An
      earlier synthetic warm round expired after 404 admissions out of 500. The
      [resident matrix](channel-concurrency-lab.md#cold-and-warm-resident-bursts)
      now covers 2, 8, 16, 32, 128 and 500 on native Iroh and the local Solana
      validator, both at normal speed and with 5 ms added per journal rename.
      For each of 12 deposits, start with an unopened pool, complete two full
      bursts, compare the channel ID and balances on both peers and check the
      finalized refund. All 2,744 calls completed. Every extra call was denied
      at capacity. Both replicas together reached 500 processing slots in each
      of the four largest bursts. Normal storage charged 90,656 and returned
      909,344. Delayed storage charged 91,440 and returned 908,560 on its own
      deposit. Neither retained a hold. Two additional
      [500-wide repetitions](channel-concurrency-lab.md#repetitions-at-width-500)
      completed 4,000 more calls on four deposits. Minimum quote margins were
      5,509 and 6,434 ms. The second repetition included the H79 fix. Compare
      each journal before closure, then verify final balances on the local
      validator. Even at a 64-token target, 491 completed generations waited for
      terminal approval at peak. See H87 for the rolling workload.
      [Queued starts](../tests/session-pool-burst.test.ts) reached only two of
      three independent preparations before the fix. The cold and warm cases now
      reach three before releasing the paused siblings. A fourth request gets
      BUSY. At width 18, hold the opener in generation and 16 siblings in
      preparation. A late caller previously bypassed the limit after the queue
      emptied. It now waits while another seller finishes, then completes on the
      original deposit. Verify all 18 results, the total charge and zero holds.
      [Terminal checks](../tests/lab/channel-resident-proof.test.ts) detected
      two counterexamples to aggregate-only accounting in the lab. Reject
      duplicate IDs and swapped amounts even when totals match. H31 still
      requires the installed application with its configured rate limits. The
      two largest widths here used lab-only budgets.
      [Native benchmark](../tests/lab/channel-benchmark.ts) compares the same
      Qwen3 workload on the direct adapter and through session/7 on a local
      validator. Count every offered request at 1, 2, 8, 16 and 32. With
      immediate dispatch before separate admission, each engine completed only
      4/8, 4/16 and 4/32 through Iroh. The remaining requests never reached the
      adapter. A bounded queue in the lab is a separate experiment. It cannot
      satisfy the native burst requirement. Require both peers to agree on the
      signed total, release all reservations and verify the refund. Use the
      [measurement checks](../tests/lab/channel-benchmark.test.ts) and
      [paired benchmark procedure](channel-concurrency-lab.md#direct-and-iroh-benchmark).
      Advance the test clock between every read. Require the full protocol
      lifetime measured from each quote's own issue time, an observation no
      later than issuance and a new timestamp on the next quote. The former
      two-read fixture failed at signing before dispatching a paid request.
      [Frame budgets](../tests/session-quota.test.ts) cover the funded peer,
      current quote width, handoff, rollover, exhaustion and the administrative
      refund. [Stream control](../tests/batch-channel-transport.test.ts)
      requires ordinary admission before dispatching a snapshot.
      [Native stream credit](../tests/batch-window-streams-native.test.ts) opens
      three successive streams, completes two rounds of 500 on one connection
      and holds every response of the next 500 until the last arrives. Require
      the application limiter to deny another slot. This isolates transport
      credit from model and journal throughput.
      [First delivery](../tests/batch-window-first-checkpoint.test.ts) checks
      certified prefixes, matching approved amounts, failure before signature,
      cancellation and explicit target overrides. Verify an eight-token first
      target at 2 and 128, with 64 for widths 1, 129 and 500.
      [Paired measurements](channel-concurrency-lab.md#funded-launch-comparison)
      completed through 32 with one fully reconciled deposit per profile. The
      shorter first block improved first-text medians at low concurrency. Check
      the tail and full completion separately at high concurrency.
      [Wide bursts](channel-concurrency-lab.md#scaling-beyond-32) count rejected
      calls and both remaining reservations. An incomplete burst cannot prove a
      final refund. In the
      [H60 injections](channel-concurrency-lab.md#request-level-interruption-and-restart)
      the live request retained 1,200 after three simultaneous refusals on each
      engine. Only that request and a fifth call ran. The same channel closed
      for 2,032 and refunded 997,968 after restart. A separate cut before
      sending left exactly one full charge. Demand both port traces and zero
      remaining holds after closure. Include a delayed terminal cleanup after
      compaction with a saturated ordinary writer and verify it cannot mask an
      already approved response. The final 128-wide probes with spare QUIC
      credit reached 128 overlapping adapter calls and reconciled both engines.
      Compare the eight-token and uniform 64-token first targets at 500 over the
      same transport. Keep the original time limits. H62 requires completed
      replies and exact signed amounts within those limits. Series D and E
      completed 500 responses on each engine, with fresh deposits for each
      burst. Each automatic run approved 509,016 units including warm-up,
      released all holds and refunded 490,984. Peak adapter calls reached 420 on
      Ollama and 421 on llama.cpp. In the
      [fixed comparison](channel-concurrency-lab.md#fixed-500-request-comparison)
      both engines completed all 500 calls with either first target. Using 64
      saved 500 checkpoints per burst. The
      [rolling workload](../tests/lab/channel-pressure.ts) then replaced calls
      as they finished. Both engines completed 1,000 calls on one channel each
      at width 500. Each
      [per-request bill](../tests/lab/channel-burst-proof.test.ts) agreed with
      the recount, signed checkpoint, acceptance and ACK. Each peer retained
      649,016 including warm-up, with zero holds and a verified refund of
      350,984. The
      [mixed results](channel-concurrency-lab.md#mixed-workload-results) record
      completion maxima of 153,928 and 175,110 ms within 180,000 ms. Terminal
      acceptance p95 exceeded 127 seconds on each engine. H87 and H31 remain
      open for application throughput under actual seller limits.
      [Admission behind checkpoints](../tests/batch-window-admission.test.ts)
      queues 33 checkpoints and admits a new reservation after the first 32. The
      next place goes to the earliest deadline with stable arrival order for
      ties. A live model callback has a shorter scheduling budget than a
      finished generation. A separate test advances the clock to the queued
      offer's exact expiry. The late call had previously completed. It now
      returns a verified expired refusal without an engine call or seller hold.
      Two earlier completions retain their 160 units and neither peer has a
      reservation. A recovered stop before the first prefix retains zero
      charges. After accepting a 32-unit prefix, a failed terminal write remains
      a writer failure even if the model previously acknowledged a stop by
      throwing. For H63, correlate safe phase codes with the specific unresolved
      operation. Exercise
      [concurrent failures](../tests/seller-execution-phase.test.ts),
      [engine codes](../tests/seller-engine-failure-diagnostics.test.ts) and
      [live prefix recovery](../tests/lab/channel-execution-failures.ts). The
      [three injected failures](channel-concurrency-lab.md#h63-fault-isolation)
      retained 0, 312 and 312 units. The sibling and the next request each
      completed for 376. After restart both peers agreed on 1,376, zero
      reservations and a 998,624 refund on each engine. The original 226 errors
      remain unattributed. A generic
      [mapped error](../packages/protocol/src/batch-channel-validation.ts)
      cannot identify the failed component. For H150, reproduce a sibling
      finishing between a confirmed refusal and its write in
      [decline races](../tests/batch-window-decline.test.ts). Starting from 137
      units in use by a healthy sibling, one failed request left 337 and two
      left 537. Require 137 after each verified release and retain the higher
      amounts if the digest or cumulative proof fails.
      [Grouped writes](../tests/batch-window-decline-group.test.ts) reject a
      duplicate, a different channel or amount, an inconsistent total and a
      signed prefix. Check the surviving 137 after reopening. The
      [burst observer](../tests/lab/channel-burst-proof.test.ts) must count each
      released request even when they share one durable write. The
      [three simultaneous unbilled failures](channel-concurrency-lab.md#h150-simultaneous-unbilled-releases)
      held zero after recovery with each engine. The next request used the same
      channel and closed for 376 with 999,624 returned. Keep the proof reader
      and grouped release in one module, run `pnpm node-kit:check` and repeat
      the decline cases after changes to that module.
      [Channel cost measurements](channel-concurrency-lab.md#where-channel-time-goes)
      separate voucher signing, verification, local RPC reads, journal work and
      durable writes. The [profiler tests](../tests/lab/channel-cost.test.ts)
      check overlapping intervals, scoped probes and incomplete evidence. For
      H64, compare the same workload and storage with profiling disabled before
      and after a change. Require lower time to first text and completion at the
      target load, intact approval boundaries, restart from each durable
      transition and exact reconciliation. A faster microbenchmark cannot close
      this finding. [Admission order](../tests/batch-block-parallel.test.ts)
      lets two independent reservations reach the seller before either returns.
      With five active streams, hold the second checkpoint, queue an older
      continuation and three new first prefixes, then release the writer.
      Require two first prefixes, the waiting continuation, then the remaining
      first prefix. The five answers and warm-up must cost exactly 480 units.
      [Grouped holds](../tests/channel-hold-publication.test.ts) require two
      publications for 32 adjacent reservations on each peer. Pause the first
      seller verification and let the second enter. Neither may take funds
      early. Cross the chain freshness deadline during verification and require
      zero grants. A checkpoint between two reservations seals the first group.
      [Turnless approval](../tests/approval-without-turn.test.ts) preserves the
      exact pending approval when the seller has no ordinary place.
      [Quiet connections](../tests/quiet-connection-places.test.ts) and
      [stop admission](../tests/session-stop-admission.test.ts) exercise
      connection reclamation separately from a funded window. The
      [repeated measurements](channel-concurrency-lab.md#recovery-and-storage-comparison)
      completed 500 calls on each engine without extending deadlines. At 128,
      median first text and completion fell on both engines. At 500 the initial
      comparison had no valid baseline, and the historical series E was faster
      on Ollama. The
      [reverse comparison](channel-concurrency-lab.md#repeating-500-wide-bursts-in-both-orders)
      confirmed lower median completion on both engines. Even the faster repeat
      had median first text 842 ms above the old Ollama result and 15 ms above
      the old llama.cpp result. Compression alone left H64 partial despite
      [82.5–82.6% fewer journal bytes written](channel-concurrency-lab.md#snapshot-costs-after-compression).
      The four earlier 500-wide bursts per engine, including one profiled burst
      each, reconciled every terminal approval and returned 490,984 per channel.
      [Grouped holds and immutable siblings](channel-concurrency-lab.md#grouped-holds-and-first-prefix-scheduling)
      then reduced median first text and completion in both repetitions on each
      engine. The [unprofiled benchmark](../tests/lab/channel-benchmark.ts) sent
      500 requests at once per engine with a 64-token initial target. Median
      first text fell by 25.6–26.2% on Ollama and 9.2–15.9% on llama.cpp. Median
      completion fell by 16.2–20.5% and 12.0–16.8% respectively. Each run used
      the same existing deadlines. The separate profile using
      [publication counts](../tests/lab/channel-cost.test.ts) recorded 8,500
      validations per burst, 1,500 signed approvals and five separate durable
      steps per approval. Every measured final burst reconciled 500 IDs plus the
      warm-up, 509,016 charged, 490,984 refunded and no remaining holds. This
      closes H64 for one warm burst at the tested rate override with 32 engine
      slots. The resident matrix above covers H05 and H41 separately. For H65,
      [direct failure tests](../tests/lab/channel-benchmark.test.ts) preserve
      only known engine codes and count unclassified failures. The original
      generic code cannot identify the cause. Check direct capacity before
      attributing a shortfall to the payment channel. On Ollama the first two
      unprofiled direct controls completed all 500 with total p95 of 45,732 and
      36,767 ms. There were 32 server slots. Neither run used a client queue or
      a retry. This does not imply 500 resident model contexts. H66 extends H60.
      In a 500-wide llama.cpp profile, the failed burst returned with 506,656
      approved and 184 held at the buyer versus 506,648 and 192 at the seller.
      Equal combined exposure does not establish which request is recoverable.
      Interrupt between signature persistence and seller acceptance. Reconcile
      the original channel after interruption, verify evidence per request and
      check the final refund. A complete new deposit cannot resolve an old
      disagreement. The controlled reconstruction repeated this split on the
      local validator and LiteSVM. On each interrupted deposit, 205 full charges
      including warm-up and 296 prefixes came to 506,648. The refund was 493,352
      with no hidden terminal replay. The old aggregate has no recoverable
      per-request evidence and remains excluded. The
      [beta 20 repeat](channel-concurrency-lab.md#request-level-interruption-and-restart)
      reproduced the two controlled settlements. The native llama.cpp hidden
      terminal timed out at close once and passed in isolation with the same
      deadlines. Keep the failed attempt distinct from the successful repeat.
      Following the immutable-row change, the full recovery, refusal and
      distribution sequence passed all 14 cases together, including that cut.
      [Durable journal](../tests/channel-compressed-journal.test.ts) checks
      plain and compressed reads, failed writes, interruption around rename,
      interleaving, restart and closure.
      [Copy isolation](../tests/channel-block-copies.test.ts) requires zero
      full-window deep copies across the five durable steps of a clean block
      approval. Reject a wrong cumulative amount on both peers, mutate returned
      values, then complete both interleaved siblings at the exact total.
      [Concurrent refusals](../tests/batch-window-release.test.ts) hold another
      stream open, reject equal-size substitutions and check older snapshots.
      Cancel the fixture after just one admission. The wait must stop even if
      its sibling never joins. No financial release follows from cancelling a
      test barrier. [Interrupted executions](../tests/batch-window-cut.test.ts)
      require STOP and release proof for the exact execution, including after
      restart. Keep 200 local units if the correct release digest still leaves
      one unaccounted unit at the seller. With a consistent repeat, require zero
      holds, one original generation and one deposit.
      [Request-level recovery](../tests/batch-window-reconciliation.test.ts)
      verifies the charge of each API key and each request when the last
      signature is missing at the seller or its acknowledgment never arrived.
      [One-sided restart](../tests/batch-window-reconciliation.test.ts) checks
      that a buyer which never restarted clears both paid prefixes after a
      proven close. Require archival proof on both sides, withhold it when a
      digest is missing and keep a zero-charge question retryable.
      [Archive retention](../tests/batch-session-archive.test.ts) preserves two
      paid interruptions across four generations. On older compacted generations
      the archive keeps the latest 256 interrupted question digests. The live
      generation and retained entries keep their own rows. Missing proof must
      still withhold release.
      [Native interruption](../tests/lab/channel-approval-recovery.ts) cuts at
      three points, reopens both journals and peers with the same identities,
      checks each request, verifies the final transfer and rejects any repeat
      generation. The separate pre-send cancellation must leave the other
      generation running with its entire hold intact.
      [Three simultaneous refusals](../tests/lab/channel-refused-siblings.ts)
      keep one generation paused, reject three other calls after local holds,
      check both journals by request ID, reuse the channel and restart before
      closing. [Approval cohort](../tests/lab/channel-approval-cohort.ts)
      reconstructs the eight-unit split with 500 holds and one warm-up. Require
      the same deposit before and after recovery, one final transfer, no replay
      of the hidden block and 501 individually attributable charges.
      [Burst accounting](../tests/lab/channel-burst-proof.test.ts) correlates
      each side's accepted amount and outstanding holds with the port calls. A
      matching snapshot alone cannot prove delivery, recovery or a refund.
- [x] **C04** Verified. [Shared seller](../tests/lab/channel-transports.ts) puts
      two buyers and two offers on one two-slot GPU admission pool. A opens on
      native Iroh and reuses that channel through the production HTTPS peer. Two
      requests share one negotiated session/7 connection. Reject a second
      concurrent data connection for A. B completes via Iroh while A holds one
      slot. At two A calls, deny B's slot, a third A preparation and a third
      channel request. Each buyer deposits once. Close for 240 and 160
      respectively. Limits are fixed at startup. Generation is synthetic, so GPU
      throughput remains outside this proof.
- [x] **C05** Verified. [Backpressure](../tests/channel-pressure.test.ts) fills
      A's three-byte sink. Only one A checkpoint reaches the seller journal
      while B completes three streams and approvals on the same connection.
      Sample heap growth below 64 MiB after each completion. Cancel only A,
      release all holds and close for 352. The heap check is a regression
      threshold for this workload.
- [x] **C06** Verified. For H199, run
      [both stop paths](../tests/lab/delegated-interrupted-prefix-native.test.ts)
      with the same native stream and deterministic tokenizer. Check the
      seller's advertised protocols. A delivered stop allows a verified final
      count of 65 output tokens including the trailing space. Check 138 approved
      units, an open channel and no outstanding key or seller reservation. If
      the control path is unavailable, keep the last signed 64-token prefix at
      136 units. Verify a cooperative refund of 9,864 or hold the uncertain
      authorization for review until there is independent evidence. Repeat the
      missing-control case with
      [two clients](../tests/lab/paid-channel-recovery-acceptance.test.ts) and
      [independent sellers](../tests/lab/buyer-open-partial-fallback.test.ts).
      [Duplicate stops](../tests/channel-pressure.test.ts) target C twice before
      reservation, after reservation before START, at the first block and after
      END. Keep the sibling's 168-unit hold and let it finish. Require zero or
      one generation, C charges of 0, 0, 32 and 80, matching snapshots, zero
      final holds and exact refunds. If the seller's snapshot omits the sibling
      hold, retain C's 200 units pending reconciliation even after the sibling
      finishes. Both stop hooks must return the real reservation grant so the
      test exercises cancellation after admission and before generation. For a
      busy refusal beside an approved prefix, reject reports of both zero and
      169 remaining units instead of 168. Preserve both holds until
      reconciliation. A [timeout](../tests/batch-window-cut.test.ts) that omits
      an admitted 137-unit sibling must retain all 337 units. With consistent
      proof release only the failed request.
      [Simultaneous pre-admission refusals](../tests/batch-window-release.test.ts)
      may omit other unconfirmed local holds with exact request absence, but
      cannot erase an approved sibling or exceed the other reservations.
- [x] **C07** Verified. [Engine faults](../tests/channel-pressure.test.ts) fail
      before output or after an acknowledged prefix. Check zero or 32 units and
      complete the next call. A hung engine ignores cancellation after delivery.
      Its verified terminal recount signs 40 units. Keep its slot occupied until
      the engine actually exits, complete another call on the healthy slot, then
      reclaim both. Close for 200 including warmup. During an
      [interrupted request](../tests/batch-window-decline.test.ts) observe the
      seller's named release again if a sibling advances the cumulative amount.
      Retain the hold if the disagreement outlasts the bounded proof reads.

## Financial correctness

- [x] **F01** Verified.
      [F01 competing block holds](../tests/channel-acceptance.test.ts) exercises
      both adapters with a synthetic 1,000,000-unit deposit. Exactly one
      competing 600,000 hold succeeds. Reject 400,001, admit 400,000, then
      reject one more unit. Both snapshots agree, cumulative usage stays zero
      and the buyer signs no additional message. This is an adapter admission
      test. [Mixed refusals](../tests/channel-hold-publication.test.ts) reject
      2,100 against 2,000 and interrupt the write for a valid 1,000. Require
      LIMIT then UNAVAILABLE and zero held. Repeat with a wrong peer on the
      seller and preserve BINDING. Check that a duplicate and a malformed row
      leave the next valid sibling's budget intact. Observe both peer results
      immediately so that an expected refusal cannot escape the test.
- [x] **F02** Verified. Check
      [concurrent unbilled releases](../tests/batch-window-decline-group.test.ts)
      against the original journal before and after restart. Require a unique
      target and matching digest per hold, exact remaining collateral and no
      pending or approved checkpoint on a released request. For H151,
      [restore a closing buyer](../tests/batch-window-decline-native.test.ts)
      after a successful close request and after a blockhash read failure before
      the control message. In both cases reject the two earlier seller proofs,
      preserve the journal bytes and verify the original 400 reserved units
      across another restart.
      [Competing releases](../tests/session-pool-release-together.test.ts) must
      share a single close when two questions need the same idle deposit. A
      seller with an uncertain payment keeps its deposit reserved.
      [Local validator distributions](../tests/lab/channel-distribution.ts)
      reserve A/B/C at 300,000/200,000/100,000 against 1,000,000 test units.
      Finish B at 80,000, confirm C at zero and advance A by 40,000 then 60,000.
      Both peers show 400,000 → 520,000 → 620,000 → 620,000 → 820,000 available.
      Require 180,000 charged, 173,088 to the seller, 6,912 to treasury and
      820,000 returned in both final-only and incremental settlement. Check
      payee rounding at each step and reconcile finalized receipts. Both local
      validator schedules passed with the distributed account as charge
      evidence, including the incremental 80,000 and 120,000 steps. A partial
      [token movement](../packages/x402-upto-metered/test/receipt.test.ts)
      cannot by itself prove a release. Reject an unknown refund in this lab.
      The inputs are deterministic signed bills. For comparison, the
      [mixed engine schedules](channel-concurrency-lab.md#interleaved-block-validation)
      with Qwen3 and Qwen2.5 settled 300,000 and returned 700,000 at close, then
      settled 320,000 and returned 680,000 on a fresh incremental channel.
      Generated lengths can vary. Recount each signed prefix independently.
      [Block deltas](../tests/batch-block-window.test.ts) include duplicate
      verification at zero additional charge.
      [Key release](../tests/buyer-api-key-window-release.test.ts) compares the
      delegated allowance with both channel holds after pre-send cancellation, a
      confirmed unsigned release and a refusal interrupted before proof.
      Releasing an unrelated or uncertain key hold fails this check.
      [Interleaved settlement](../tests/batch-window-reconciliation.test.ts)
      ties each key and request to the original channel. Accept 60 when the
      seller only received the 20 and 40 prefixes or 68 when it also received
      the final eight. Withhold attribution on an unsupported split.
      [Receipt conservation](../packages/x402-upto-metered/test/receipt.test.ts)
      rejects unbalanced partial evidence.
      [Native settlement schedules](../tests/lab/channel-local-blocks.ts)
      recalculate each charge from metered units and require successive
      per-request indices and cumulative totals. Require four distinct accepted
      requests in each schedule. Compare the final balance and both payees after
      reopening the buyer. Run the same charge check on exactly two
      [interrupted requests](../tests/lab/channel-engine-restart.ts) in H175.
- [x] **F03** Verified. Check that the
      [split receipt intervals](../tests/receipt-v3-intervals.test.ts) exclude a
      sibling's positions and reconcile separate fee deltas. Keep the same
      request identity across retry. Check that the
      [private estimate](../tests/offer-earnings.test.ts) sums changes to the
      seller share when checkpoints interleave. For H185, require complete
      [hosted stream usage](../tests/engine-prompt-cache.test.ts). For H186,
      [two consecutive bills](../tests/offer-profit.test.ts) for 34 atoms each
      contribute 32 and 33 to the seller. With no margin target, vary only the
      private cache costs across two seller configurations. Require identical
      offers and net revenue with different estimates for the same usage
      [in HOST07](gateway-free-acceptance.md#hosted-models-and-seller-earnings).
      In the
      [local validator reconciliation](../tests/lab/gateway-hosted-reconciliation.ts),
      check 564 approved, 542 for the seller, 21 for the treasury and one
      rounding atom. Repeat block, receipt, reservation, START and ACK.
      Legitimate retries must return the same result and charge once. Reject an
      ID reused with changed terms.
      [Voucher replay](../tests/batch-block-resume.test.ts) checks repeated
      recovery without execution.
      [Block retries](../tests/batch-block-window.test.ts) cover duplicate
      signatures, checkpoints and ACKs including altered proof.
      [Live START](../tests/batch-window-start.test.ts) shares one result across
      matching observers, preserves one stop handle and one receipt per side and
      charges 80 once. A second live hold returns the same terms without
      granting another execution. Reject changed terms, a different streaming
      callback and a second remote EXECUTE. After completion or restart recover
      only financial proof. Never store or regenerate text. A duplicated receipt
      must not charge again.
      [Receipt intervals](../tests/paid-session-receipts.test.ts) match three
      pairs for both schedules. With A1, B, A2, request A excludes B's range
      from 126 to 216. Each request owns 90 and the total is 270.
      [Interval and fee checks](../tests/receipt-v3-intervals.test.ts) and
      [signed exchange](../tests/receipt-v3.test.ts) cover H45. Verify both
      sides preserve each gap and never count a sibling's fee. With an old
      collector [delivery](../tests/receipt-v3-delivery.test.ts) defers 50 split
      receipts and still drains a legacy receipt. On upgrade, retrying the pair
      preserves one item in D1. Missing terminal evidence, more than 256 gaps or
      more than 6,144 canonical seller bytes can prevent receipt creation.
      Signed billing remains authoritative.
- [x] **F04** Verified. Reorder and interleave blocks and inject stale evidence
      after renewal. Reject only the offending operation, preserve monotonic
      totals and prevent cross-channel or cross-generation attribution.
      [Interleaved deltas](../tests/batch-block-window.test.ts) reject stale
      totals. After renewal, replay the previous voucher against an identical
      request with two active holds. Both new requests must still finish.
      [Completion orders](../tests/channel-completion-orders.test.ts) run all
      six orders against both adapters. Require six signed checkpoints, one
      deposit of 1,000, a charge of 655 and a refund of 345 with no holds.
      [Seeded schedules](../tests/lab/channel-seeds.ts) compare policy and
      protocol decisions to an independent SQLite ledger after each action.
- [x] **F05** Verified. Exercise 128, 129 and 500 active entries, the byte
      budget and the 65,536 threshold. Compact, restart and drain. Preserve
      pending proof, reject early when full and never lose or duplicate a hold.
      [Compressed state](../tests/channel-compressed-journal.test.ts) enforces
      both size budgets and preserves the last signed block across compaction. A
      smaller file does not create room for another reservation.
      [Writer queue](../tests/channel-writer-window.test.ts) starts 33
      simultaneous reservations on each peer without waiting for the first
      write. Require slot 34 to fail, the shared ordinary limit to remain at 32,
      duplicate holds to stay idempotent and the signed delta to agree after
      rejecting a mismatched amount. Reuse one signed deposit on both peers for
      33 simultaneous warm opening checks. Require one claim, matching replay
      observations and unchanged balances. Cold openings and unrelated status
      checks must still refuse the 33rd operation. This checks writer admission
      separately from the full network burst. Repeat 33 confirmed opening checks
      immediately after the deposit and before the first reservation. Cancel 33
      signed prefixes while the ordinary writer and launch budgets are busy.
      Require all 66 releases across both peers, zero remaining reservations, a
      signed total of 66 and successful reuse. Exercise explicit unbilled
      failures and matching buyer declines separately. Reject wrong channel,
      digest or ceiling. Never discard an unsigned hold on teardown or a pending
      signature on an unbilled release. After terminal acknowledgement, repeat
      cleanup with all 32 ordinary positions occupied. Check that the charge and
      all sibling holds stay unchanged. This covers the complete identifier
      while still retained. A compacted suffix alone cannot identify a release.
      [Folded charges](../tests/batch-session-forgotten.test.ts) cover
      individual history.
      [Interleaved history](../tests/channel-folded-window.test.ts) charges A by
      20, B by 30 and A by another 40. Fold both requests after 64 more
      completions and reread the journal. For the original bases, require A to
      report 60 at 90 and B to report 30 at 50. Verify both finalized charges
      before and after renewal. Refuse a different base. Test missing legacy
      evidence, malformed points and eviction under byte pressure without
      discarding the replay guard. [Wide journals](../tests/lab/channel-wide.ts)
      hold 128, 129 and 500 unsigned block requests, refuse 501, reopen both
      peers, release in reverse and reuse capacity. A separate 129-hold run
      folds completed bills and recovers a pending signature after restart.
      [Budget tests](../tests/channel-budget.test.ts) inject byte pressure and
      seed a private record with 65,534 folded requests before two live holds.
      Refuse the next hold without corrupting either journal. This boundary
      check does not measure 65,536 successive generations. With synthetic
      padding and the actual 524,288-byte limit, 350 bytes free must reject
      before either journal changes. With 7,600 bytes free, admit three
      requests, reject the fourth and sign six interleaved blocks. Confirm
      600,000 charged, 400,000 refunded and zero reservations. For whole
      requests on a concurrent channel, 300 bytes free must reject before
      publication. With 5,600 bytes free, accept three, refuse a fourth, finish
      in reverse and return 999,970 after charging 30. Keep the default
      sequential profile unchanged.
      [Window limits](../tests/batch-session-window.test.ts) also reject an
      oversized adapter window. The rolling load in
      [wide journals](../tests/lab/channel-wide.ts) signs 500 terminal bills
      with up to 32 outstanding reservations. Verify both sides at every ACK,
      charge 5,000 and return 995,000 on the synthetic chain. This measures
      serial approval latency separately from engine and transport costs.
      [Reverse drain](../tests/channel-drain.test.ts) checks that folding
      follows acceptance order, with and without refilling slots. Retain the
      latest signed proof across restart. Profile 500 approvals again with all
      500 reservations outstanding. Sample journal size and queue delay.
      Snapshot and receipt reads must not clone the whole window.
      [Slow delivery](../tests/channel-slow-receipt.test.ts) holds a terminal
      consumer through a sibling ACK and forced folding. Both 80-unit answers
      must return their own proof.
- [x] **F06** Verified. Top up while some calls fit and others exceed the
      balance. Lose the ACK and close. Require one effective recharge, no
      pending credit spent, no close with unresolved debt and distinct lifetime
      and usable totals. [Sequential top-ups](../tests/buyer-top-up.test.ts)
      cover uncertainty.
      [Sequential queue](../tests/buyer-channel-recharge.test.ts) verifies each
      waiting caller spends once after replenishment.
      [Native handshake](../tests/session-top-up-wire.test.ts) authenticates the
      recharging buyer and returns the confirmed amount on the top-up connection
      while the window endpoint omits sequential execution. The test requires
      both an open channel and the negotiated window for this path. The test
      fixture signals channel opening before eligibility is checked on Iroh.
      [Concurrent recharge](../tests/channel-recharge-window.test.ts) over
      native Iroh and TCP replenishes 16,000 only after both streams finish,
      keeps the same channel and spends another 800 from it. A missing signature
      acknowledgement prevents recharge.
      [VM proof](../tests/lab/channel-financial.test.ts) applies one 12,000
      increase despite a lost ACK. Reject overspending until confirmed, settle
      38,000 and refund 4,000.
- [x] **F07** Verified. Advance the VM clock through expiry during generation,
      forced withdrawal and grace. Retain settlement and recovery proof without
      early release or authorization beyond terms.
      [Expired intents](../tests/batch-block-product.test.ts) and
      [forced close](../tests/batch-session.test.ts) are separate fixtures.
      [Combined VM timeline](../tests/lab/channel-financial.test.ts) checks a
      9,000 signed prefix and a separate controlled engine crossing expiry. Keep
      the earlier signed total and reject new approvals. With the seller
      offline, require a zero collection and refund the deposit only after the
      withdrawal delay and safety margin.

## Recovery

- [x] **R01** Verified. [Process loss matrix](../tests/lab/channel-crash.ts)
      verifies the original deposit with the parent's observer and passes the
      child an in-memory digest of the channel, amount and transaction. Only a
      matching opening may start work. The matrix stops the child hosting both
      peers (`channel-interrupt.ts`) before and after seller intent, buyer
      intent, signature request, voucher persistence, send, acceptance, ACK and
      key ledger post. Require one llama.cpp invocation per case, reopen both
      journals and the ledger, and never regenerate. Before durable voucher
      storage the final charge is zero. Afterwards both peers converge on 30
      units from the original approval. Unposted reservations remain explicitly
      blocked for review. A posted charge survives once. Require a known refund
      before comparing atomic balances. The default uses the local validator
      after send and a synthetic chain elsewhere. Verify the
      [profile and deposit binding](../tests/lab/channel-crash-proof.test.ts)
      and repeat with `GYBLOS_LAB_CRASH_VALIDATOR=all`. Require 16 local
      validator settlements, seven full refunds and nine charges of 30 with
      999,970 returned each. The test transport is an in-process message port.
      See also [CLI process loss](../tests/lab/channel-apps.ts). The loopback
      engine relay holds the first real bytes after the same request has been
      reserved on both sides. Verify the same pending request ID before stopping
      the process. Require unchanged cumulative charges on restart, zero holds
      on each side and the same channel and deposit. The test does not assert
      that an unknown or mismatched hold is releasable. Check the
      [negative cases](../tests/batch-window-cut.test.ts), including a valid
      release digest with an excess seller reserve, and
      [reopened journals](../tests/batch-block-window.test.ts). When
      [compacted evidence](../tests/channel-folded-window.test.ts) lacks the
      signed total, keep the reference unresolved across restart. Interrupt
      [journal publication](../tests/batch-journal-publication.test.ts) after
      linking the temporary name. Across two restarts, the buyer must retain the
      four-slot journal byte for byte. The seller returns the unused slot for an
      empty, never-funded preparation. Reject foreign links. In the
      [CLI interruption test](../tests/lab/cli-e2e-cut-journal-link.test.ts)
      stop the buyer and then the seller at that boundary with a recounted
      model. Neither interruption may move the simulated balance. On explicit
      retry, require one opening, the same channel ID and four-slot width at
      both ends, and equal positive cumulative totals.
- [x] **R02** Verified. [Lost B acknowledgement](../tests/channel-loss.test.ts)
      suspends A at a verified prefix. Disconnect B after the seller accepts its
      signed voucher and before the buyer gets the ACK. With A live, a status
      check must keep the seller blocked and refuse new work without generation.
      A second seller completes work for the same buyer. Stop A and deny
      recovery proof. All 10,000 units remain committed with zero refund.
      Restore proof and require the identical signature once, unchanged
      cumulative total, no replay and reuse without another deposit. This uses
      the buyer pool with two loopback sellers and a synthetic ledger.
      [Failed key-store write](../tests/buyer-managed-receipt.test.ts) also
      rejects lookup after an approved request when the delegated ledger becomes
      unavailable. The HTTP listener must stay responsive.
      [Restart both peers](../tests/lab/channel-approval-recovery.ts) separates
      an unaccepted sealed tail, a recoverable signed prefix and an accepted
      terminal with lost ACK. Require zero, one and one identical authorization
      replays respectively, with no additional generation.
      [Native recovery](../tests/lab/channel-local-blocks.ts) separately
      interrupts a fourth execution after C01 on the same validator channel.
      Wait for the seller to release its hold, then require a single identical
      voucher, no extra inference and matching signed totals at closure. Reopen
      the buyer journal before retrying. Deny the first status proof and reject
      a fifth reservation. Record elapsed time since both the cut and proof
      restoration. With Qwen3 on llama.cpp and vLLM and Qwen2.5 on Ollama,
      recovery took 116 and 109 ms from the cut, 72 and 64 ms from restart, and
      27 and 20 ms from proof availability for final-only and incremental
      distribution respectively. These are local observations.
- [ ] **R03** Partial. Race two recovering owners and restore a stale copy. Only
      one may sign. Both must stop if current authority cannot be proven.
      [Process lock interleavings](../tests/process-lock-crash.test.ts) cover
      local exclusion.
      [Owner recovery](../tests/channel-recovery-faults.test.ts) counts signer
      calls with two contenders and a stale journal plus lock. Both stop on
      replacement while the original owner holds the lock. Restoring all local
      state after all owners exit remains unproven.
- [x] **R04** Verified. Inject write failure, disk exhaustion, journal
      corruption and telemetry outage separately. Financial failures must stop
      unsafe progress. Telemetry loss must leave billing and responses
      unchanged.
      [Failed durable intent](../tests/session-pool-uncertainty.test.ts)
      prevents construction.
      [Atomic replacement](../tests/channel-compressed-journal.test.ts)
      interrupts buyer intent, signature and acknowledgment on both sides of
      rename. Require the last complete checkpoint on restart and refuse
      malformed, oversized and inconsistent envelopes.
      [Grouped interruption](../tests/channel-hold-publication.test.ts) cuts
      both buyer and seller publications before and after rename. Both cuts
      grant zero executions. Reopen to zero or all eight holds respectively,
      with zero cumulative payment in both cases.
      [Persistence faults](../tests/channel-recovery-faults.test.ts) inject EIO
      and ENOSPC with overlapping reservations, truncate a journal and fail a
      telemetry sink. Require no signature before durable intent, no second
      signer call after failed voucher storage for blocks or whole responses and
      no effect on signed totals from telemetry failure.
- [x] **R05** Verified. Make the channel visible immediately, at 5 seconds, near
      the deadline and beyond 30 seconds. Lose the submission response. Require
      prompt success, bounded recovery, no duplicate deposit and no timeout-only
      release. [Polling](../tests/buyer-opening-wait.test.ts) and
      [slow deposit](../tests/batch-session.test.ts) cover subsets.
      [Lost opening](../tests/lab/channel-visibility.ts) drives simulated
      visibility at 0, 5, 29.5 and 32.5 seconds using elapsed time. Lose both
      replies, compare both OPEN payloads, observe one deposit, two executions
      and an exact refund. A missing refund amount fails the comparison before
      conversion to atomic units. This isolates recovery with a controlled chain
      observer and a fixed quote clock. Repeat five times for twenty
      independently opened channels. Compare cold and warm p50, p95 and p99 with
      the nearest-rank method, keeping the visibility delays separate.

## Managed gateway

The four local cases use the
[integrated exercise](../tests/lab/managed-channel-local.ts). It runs the Worker
handlers with local SQLite and the D1 interface, synthetic identities, an
in-memory connector link, the native loopback buyer HTTP API, an Iroh channel,
local vLLM and a disposable Solana validator. The peer fixture wires the
concurrent pool explicitly. The test does not enable a production seller profile
or exercise GitHub, Cloudflare or a remote provider. Follow the
[lab instructions](managed-channel-lab.md) to repeat it. Check
[public availability](gateway-free-acceptance.md#checks-before-promotion)
separately. H88 still applies.

- [x] **G01** Verified. [One thousand calls](../tests/lab/gateway-scale.ts) use
      one buyer, one seller and one channel over ten waves of 100 accounts.
      Compare every successful response with the full upstream text in memory.
      With the controlled clock, verify 400 and 580 deliveries across two UTC
      days. With the validator, group actual completion times by UTC day.
      Deduplicate 64 replayed events without counting another generation.
      Separate admission from the eight llama.cpp generation slots. Confirm 100
      concurrent reservations per wave, 100 distinct keys and 1,000 distinct
      request IDs. One deposit, ten batch approvals and one refund must explain
      all signed usage. With controlled usage require 97,000 micro-USD captured,
      95,350 test units approved and 904,650 refunded. Repeat with
      [llama.cpp streams](../tests/lab/gateway-scale-engine.test.ts) and
      `GYBLOS_LAB_SCALE_VALIDATOR=1` in the shared workload. At 31 inputs and
      eight outputs per request verify 8,000 micro-USD captured, 7,000 approved,
      993,000 returned and zero held. Reconcile the approved 7,000 with 6,731
      seller units, 268 treasury units and one program unit. Follow the
      [balance checks](managed-channel-lab.md#shared-workload-and-signed-settlement).
      [Economics](../tests/analytics-economy.test.ts) excludes zero amounts from
      paid cohorts and flags one-sided approvals and charges. Separate
      [mixed invoices](../tests/analytics-interleaved.test.ts) retain every
      reservation ceiling but only count positively charged requests. The
      loopback [merchant flow](../tests/gateway-merchant-flow.test.ts) must
      reach 200 overlapping executions even with bounded socket setup.
      [Verified usage after a delivery error](../tests/gateway-clients-fallback.test.ts)
      exercises a failed tool conversion after approval. Verify one capture, no
      held balance and a successful second account on the same seller.
      [Shared routes](../tests/lab/gateway-engine-transports.ts) reconcile two
      owners by request ID, key ID, Activity cost and ledger reference. Compare
      the sum of gross approvals with the shared journal independently of each
      customer's retail price.
      [A delegated question](../tests/buyer-opening-probe-order.test.ts) cannot
      initiate a release after its key is blocked. If the block happens during
      release, the same question cannot issue a second balance probe.
      [Two owners](../tests/gateway-channel-acceptance.test.ts) with two keys
      each race their last affordable holds. Each pair sees one success and one
      refusal. [Pause both streams](../tests/lab/managed-channel-local.ts)
      before the first approval, confirm two active generations and one deposit,
      revoke each winning key and require 401 on reuse. Both started streams
      finish. Each account has one hold and one capture, matching per-key usage,
      no overdraft and no remaining reservation.
      [Native admission](../tests/gateway-native-bridge.test.ts) also isolates
      cancellation and keeps native capacity opt-in. A repeat on local vLLM with
      Qwen3-0.6B settled 2,598 of 1,000,000 synthetic units and returned
      997,402, with three generations, three approvals and no outstanding holds.
      A separate run with a warm engine settled 2,571 and returned 997,429.
      Require the same three approvals, three generations and zero holds.
      Compare each run to its own signed amounts. With both listeners available
      in the build, local vLLM and the local validator reconciled 2,547 charged
      and 997,453 returned with three approvals and zero remaining holds. For
      H195, check that changing a merchant batch or purchase path alone requires
      updated Gateway evidence. Repeat for journal limits, receipt upload
      parsing and window negotiation with the corresponding cases.
      [Managed transport](../tests/gateway-buyer-transport.test.ts) checks JSON
      and streaming through two keys, one channel, two generations and two
      captures on Iroh, HTTPS and dual sellers with both engine fixtures.
- [x] **G02** Verified.
      [Verified refusal](../tests/buyer-managed-timeout.test.ts) exercises a
      connected timeout, restart and concurrent sweeps. Release only the exact
      zero-use reservation. A mismatched execution digest or channel expiry
      retains the hold.
      [Buffered disconnects](../tests/gateway-stream-disconnect.test.ts) during
      capture in Chat Completions, Messages and Responses record one
      cancellation and a single verified charge. A cancelled delivery alone
      establishes neither a zero charge nor a successful response.
      [Native non-dispatch](../tests/buyer-managed-release.test.ts) binds a
      final cancellation to its original reservation. After a restart,
      [repeated lookups](../tests/gateway-native-release.test.ts) release only
      that hold once. A 503 or a mismatch cannot authorize release. In the
      [shared workload](../tests/lab/gateway-scale.ts) stop delivery on 20
      streams after first text. The seller finishes all 20. Recover signed usage
      once after both peers restart and reject 100 replays. Repeat with a
      controlled backend and on local Solana with a real engine and the full
      review delay.
      [A failed last delivery](../tests/buyer-managed-undelivered.test.ts) with
      a complete verified native reveal must survive a successful ledger write
      and restart. Look up the original request once without repeating
      inference. Run with
      [split receipts](../tests/receipt-v3-intervals.test.ts) on the same build.
      A prefix, hidden final, malformed closing data or failed write supplies no
      recoverable terminal. Preserve the original failure and require review
      when evidence is inconclusive.
      [Disconnect after approval](../tests/lab/managed-channel-local.ts) and
      before Worker delivery. Keep the hold, restart the delegated HTTP endpoint
      and key store, then race two sweeps and repeat a third.
      [Lookup](../tests/buyer-managed-receipt.test.ts) requires the original
      active key, request, pinned seller, model, rates and requested ceiling.
      The bridge sees one recovery GET. A retry gets 409 and the same ID. Check
      one capture, exact metrics, preserved delivery failure, three total
      generations and three approvals. Reconcile the seller close and buyer
      refund with the local validator.
      [Unread streams](../tests/gateway-stream-disconnect.test.ts) cancel
      delivery with no further pull. Exercise BYOK, dedicated and managed
      buyers. Keep the unverified hold and its place on the seller without
      blocking other customers.
      [Cancelled answers](../tests/gateway-cancelled-answer.test.ts) finish on
      the native buyer, post one capture from the receipt and block the seller
      only after the original deadline. A request cancelled before the buyer
      accepts it, or while it waits in a merchant queue, returns proof of no
      charge. [Forced failures](../tests/gateway-merchant-forced.test.ts) such
      as a cut tool call, an empty answer, an engine refusal or an oversized
      prompt settle or release their line, and the next customer is served. If
      capture has already begun, keep the Worker alive until one approved
      capture finishes. Never post both a capture and an uncertain hold for the
      same approval.
      [Unproven closure](../tests/gateway-merchant-closed.test.ts) leaves
      payment in review. [Rechecks](../tests/gateway-native-recheck.test.ts)
      reject mismatches. The running channel survives the endpoint restart. A
      ledger write failure makes receipt lookup return 503 with no financial
      data. Reconciliation keeps the hold and never resubmits.
      [Merchant replay](../tests/gateway-channel-acceptance.test.ts) checks
      posting after restart on the separate HTTP path.
      [Retention](../tests/gateway-native-recheck.test.ts) counts pending holds
      and the larger of later capture or release counts before accepting more
      work on any alias. Check both independent 128-entry limits and the
      [byte limit](../tests/buyer-managed-receipt.test.ts) before dispatch. Use
      a dedicated ledger for each seller and one Gateway database. The safeguard
      preserves available evidence. It cannot restore lost volumes or resolve an
      unknown charge without a valid receipt.
- [x] **G03** Verified. Check the
      [hosted buyer socket](../tooling/gateway-dependencies.test.ts) and install
      from the frozen lockfile in a fresh checkout before testing the bridge.
      For H218, distinguish the
      [buyer's wait for a fresh route](../tests/buyer-queued-discovery.test.ts)
      from [Gateway admission](../tests/gateway-free-pool.test.ts). A saturated
      free pool still refuses extra work without dispatching another request.
      Check [two tariffs](../tests/gateway-managed.test.ts) against the same
      synthetic usage. Reconcile the
      [invited Worker](../tests/lab/gateway-managed-workerd.ts) with the
      buyer-signed channel total. Require a distinct request and capture for
      each owner of the same operation name. Vary the input counts to require
      different charges. Read each response as soon as it arrives. Test both
      arrival orders and preserve the request-to-owner association. At ordinary
      rates omit the first two cache counts, enable `cache_usage_v1` across a
      restart and turn reporting off after a second restart. At the discounted
      rate retain reporting throughout. Match a positive read on the repeated
      prefix to vLLM, Activity and the recovered approval. Compare the charge
      and approval with ordinary rates for the same measured lengths. Only the
      discount reduces either amount. Match all four captures to their keys,
      reservations and D1 approvals. For H207, verify the
      [countersigned receipts](managed-channel-lab.md#invited-worker) from both
      peers with the native signers. Match the execution ID and digest before
      comparing amounts. Match each recovered cumulative amount to its D1 row
      and signed bound. Check each deposit against D1 and the initial terms.
      Reject crossed account references, one-unit discrepancies and any gap or
      overlap in the combined authorization ranges. A replay keeps the original
      ID. Revoking one key must allow the other to finish on the original
      channel. For H210 and H211, run the
      [operator rehearsal](../tests/lab/managed-channel-rehearsal.ts) with one
      key and two sellers. Verify
      [fallback revocation](../tests/lab/gateway-public-browser.ts) in the
      invited workspace. For H212, require 401 and zero browser profiles after
      return and after an exception, before disposing the outer workspace. For
      H214 and H215, repeat with two public workspaces. Require both first
      replies and their Activity IDs before key creation. Reject hidden replies,
      partial streams and composer errors. Verify one completed peer after
      cancellation, two HTTP 401 responses on revoked keys and zero remaining
      profiles. For H217, compare every visible Activity ID exactly once with
      the owner's expected requests, independent of row order. The
      [cleanup test](../tests/remove-tree.test.ts) checks transient directory
      locks, bounded retries and propagation of other errors. For H213, require
      [all four histories](../tooling/gateway-acceptance.test.ts) and
      [preflight](../tooling/d1-preflight.test.ts) for the Collector. Exchange
      the cache rate between CPU vLLM and Ollama. Check eight distinct charges
      per run, JSON and streamed usage, per-key coverage and every rendered
      Activity detail. Reopen both financial roles and the seller listener.
      Recover each operation from the buyer store after restarting the HTTP
      service. Cross-check the ordered ledger in `managed-channel-audit.ts` and
      reject transposed lines. Require the same two deposits across all four
      passes, both settlements and both refunds. Use the
      [isolated procedure](managed-channel-lab.md#two-seller-preproduction-rehearsal).
      Keep the [priced installation](network-compatibility-cache.md#rollout)
      separate. Follow the
      [native masking rollout](gateway.md#shared-buyer-masking) and
      [account and key isolation](../tests/gateway-mask-isolation.test.ts)
      checks. An upgraded [Worker](../tests/lab/gateway-workerd.ts) and socket
      must keep separate private histories for two accounts, including the two
      agent formats. Keep the original masked tool call visible in its own
      history after a refusal. Reuse the same call ID across keys and
      conversations and require the notice outside the original scope. Preserve
      the match after changing a system message or adding assistant text after
      the last user message or tool result. Check eviction, a missing tag and
      the [local buyer rules](../tests/buyer-secret-refused-history.test.ts).
      [Campaign-only catalogs](../tests/gateway-promotions-ui.test.ts) must
      identify welcome credit offers and avoid offering a free trial. Follow the
      [connector build](gateway.md#configure-a-shared-buyer) instructions.
      Require the [path checks](../tests/docs-links.test.ts) and
      [bundle checks](../tests/gateway-connector-bundle.test.ts) to pass.
      Exercise the HTTPS-only build in isolation.
      [Database upgrades](../tests/gateway-d1-upgrades.test.ts) preserve the
      original histories. Check the migrated local Worker with product analytics
      disabled before opting in to any synthetic campaign. The transport-aware
      model list feeds a local CPU vLLM seller. Two accounts use one wallet-free
      buyer across seven Chat Completions, one Messages and one Responses
      request. Seven are free. For the two promotional calls compute
      `input - cached input + 2 × output` in microdollars at the fixture rates.
      Match each charge to its grant and the owner's balance after every call.
      The [lab](../tests/lab/gateway-credits-local.ts) must reject swapped or
      repeated attributions, even if the totals match. Each revoked key receives
      HTTP 401. See the
      [independent comparison](gateway-free-acceptance.md#independent-real-engine-check).
      [Pinned catalog](../tests/gateway-https-host.test.ts) verifies route
      filtering, signed eligibility, bounded pagination and unauthenticated
      rejection. [Free streams](../tests/gateway-free-transport.test.ts) verify
      a signed seller receipt after the last text, even when the first disk
      flush takes one third of the buyer's receipt budget. Check one saved, none
      dropped, none failed and exactly one generation. A
      [stalled store](../tests/free-receipt-seller.test.ts) still expires and
      retains its slot until settled. The
      [answer deadline](../tests/free-receipt-deadline.test.ts) is independent.
      [Run out of spending capacity](../tests/lab/managed-channel-local.ts)
      while the other account can still buy. Include a free request, one BYOK
      provider success, a duplicate and an upstream failure. Assert unchanged
      paid balances and no additional generation or channel for these routes.
      [Two submissions](../tests/gateway-channel-routing.test.ts) using the same
      retained owner, API key and idempotency key result in one provider
      attempt. A new key or expired record is outside this guarantee. Provider
      and free responses in this run are controlled fixtures. Separately,
      [disconnects](../tests/gateway-free-pool.test.ts) retain cancellation
      accounting before the next read.
      [Seller limits](../tests/free-credits-bounded.test.ts) and
      [two accounts](../tests/lab/gateway-credits-local.ts) cover bounded
      promotional credit and genuinely free vLLM requests over Iroh. Run the
      Worker on workerd with isolated D1, a Durable Object WebSocket and two
      local OAuth identities. Check exact per-key totals and revocation after
      switching models. For H178, repeat with
      `GYBLOS_LAB_GATEWAY_ACCESS=invited`. The
      [private pool](../tests/gateway-open.test.ts) keeps web workspaces
      separate, denies stale public sessions and keys, and rejects a removed
      invitee while another can still chat. The
      [Worker exercise](../tests/lab/gateway-workerd.ts) admits two simulated
      invitees over one socket and rejects a third identity. For H179, use the
      same Worker test with one dedicated buyer and no web credentials. Cancel a
      pending code, verify that it cannot create a session, then approve a fresh
      simulated login. Match the free listing to a completed request, check the
      Activity ID, key limit and `Network · unknown` segment, and require 401
      after revocation. Verify deployed supply and sign-in separately using the
      [private checklist](gateway-free-acceptance.md#private-pilot). For H180,
      use the
      [two-buyer lab](managed-channel-lab.md#test-two-private-free-buyers). With
      [controlled streams](../tests/lab/gateway-workerd-pool.ts) check one
      workspace with two keys and two separate workspaces. Keep one stream
      running across overflow, cancellation of an idle peer and reuse of the
      released slot. Match timings, usage and revocations. Before headers
      exercise a TCP reset and a local client close followed by allowing the
      buyer to respond. With
      [Qwen on Ollama](../tests/lab/gateway-ollama-pool.ts) require two
      overlapping local engine calls through Iroh, one observed engine
      cancellation and matching successful usage for the other call and its
      replacement. For H181, repeat with one seller and engine slot. Require
      HTTP 429 with a matching error row for the second buyer, no duplicate
      execution and a successful request after cancellation. Record the two
      distinct buyer slots and check the second buyer's own 429 with both `safe`
      and `never` failover. Match each request and per-key totals including
      cached input. The
      [pinned seller tests](../tests/gateway-native-capacity.test.ts) check
      confirmed refusals at selection and execution. An unreachable peer or
      unrelated seller still yields 503. For H182 and H183, reject an
      [unsupported migration prefix](../tooling/d1-preflight.test.ts) and
      [unusable campaign signer](../tests/gateway-promotion-access.test.ts). For
      H184, verify [catalog readers](../tests/gateway-catalog-read.test.ts)
      detach independently and repeat
      [both campaign modes](../tests/lab/gateway-credits-local.ts) with separate
      identities. In the
      [built console](../tests/lab/gateway-public-browser.ts), check seven
      Activity rows across two isolated browser profiles, six completions and
      one cancellation. Require 401 after revoking both keys. For H189, run the
      [browser consent probe](../tests/lab/gateway-privacy.test.ts) with both
      values of Global Privacy Control. Verify that the blocked browser does not
      opt in and can still opt out. For H190, repeat the
      [signup checks](../tests/gateway-promotion-access.test.ts) with a
      malformed credit service and a valid key. For H191, check the
      [isolated lab commands](../tooling/gateway-acceptance.test.ts) and run the
      campaign with browser confirmation. For H192 compare the
      [missing, zero and positive readings](../tests/lab/gateway-scale-usage.test.ts)
      to each key's measured coverage. These are isolated lab checks.
      [Listing renewal](../tests/gateway-native-listing.test.ts) advances the
      clock past catalog expiry, verifies the seller re-signs the listing and
      checks the presence cannot outlive it. In the
      [pool client](../tests/lab/gateway-workerd-client.ts) register cleanup for
      each issued trial key. Interrupt the
      [trial](../tests/lab/gateway-workerd-pool.ts) after the pair is issued and
      then during setup of a second pair. Require 401 for every key issued by
      those trials and continued access for a pre-existing key. The
      [installer](../tests/gateway-init.test.ts) also accepts a campaign-only
      pool. Verify an unconfigured issuer cannot open that pool in
      [promotion isolation](../tests/gateway-promotion-isolation.test.ts).
      Verify concurrent model lists and welcome previews on one shared buyer
      with the [catalog tests](../tests/gateway-catalog-read.test.ts). In the
      [local campaign](../tests/lab/gateway-credits-local.ts), require two
      independent claims through one issuer, no inference on a premature
      request, and a matching Activity row for each ID. Repeat without free
      supply. The temporary Worker pins the lab campaign only.
- [x] **G04** Verified. Check
      [positive paid conversions](../tests/analytics-signals.test.ts) against
      the matching hold and verified approval. Check cache and reasoning details
      in [Messages](../tests/gateway-messages-stream.test.ts),
      [Responses](../tests/gateway-responses-terminal.test.ts) and the
      [Playground](../tests/gateway-client-timing.test.ts) after duplicate or
      changed totals. Keep the
      [selected request](../tests/lab/gateway-cache-view.ts) current even when a
      filter hides the row. Check that the
      [English and Spanish guides](../tests/docs-gateway-channels.test.ts) take
      a new account from the docs home page to a free Playground request and
      Activity before API key setup. For H216, verify that the
      [exported pages](../apps/docs/test/redirects.test.ts) use the requested
      language on the root element even when alternate translations are linked.
      Require the
      [complete reporting histories](../tests/docs-gateway-channels.test.ts) to
      cover four signed approvals and four matching receipt pairs per tariff,
      including the repeated request after the buyer restarts. Check
      [funding](../tests/gateway-analytics-funding.test.ts) and
      [per-key timing](../tests/gateway-analytics-shared.test.ts) with open and
      invited accounts. Separate missing cache coverage, zero and positive
      reads. [Reconciliation](../tests/analytics-cache-reconciliation.test.ts)
      binds the cache rate and signed count even when totals match.
      [Interleaved positions](../tests/analytics-interleaved.test.ts) require a
      declared window and allocate only the covered prefix per request. The
      [private auditor](analytics-data-health.md#evidence-contract) pins one
      model and price schedule per channel. A switch between two sellers
      exercises two channels. It cannot prove reconciliation of multiple price
      schedules within one channel.
      [Settlement](../tests/analytics-settlement.test.ts) excludes matching zero
      captures from the ten-payer threshold.
      [Eligibility](../tests/analytics-network-funding.test.ts) excludes
      duplicate GitHub identities, including the 256/257 page split.
      [Analytics replay](../tests/lab/gateway-scale.ts) preserves 980 completed
      deliveries after 64 duplicates. All 1,000 requests retain their delivery
      result and financial evidence. In the controlled workload check 12,000
      reads across 1,000 measured lines, including 190 reads recovered across 20
      cancellations. Require the actual engine reports to match the
      [independent totals](../tests/lab/gateway-scale-usage.test.ts). Compare
      completed performance with completed responses only. Check all signed
      consumption per key separately.
      [Merchant restarts](../tests/gateway-merchant-cache.test.ts) distinguish
      zero from historical, missing or invalid observations.
      [Agent routes](../tests/gateway-clients.test.ts) bind one Activity record
      to a key for each admitted call. Check cancellation and holds across
      translated responses.
      [Terminal validation](../tests/gateway-responses-terminal.test.ts) rejects
      an absent finish reason, incomplete tools, missing fragment indices and
      tools after truncation.
      [Buffered providers](../tests/gateway-clients-fallback.test.ts) must
      produce one terminal stream event for text or tools. A failed conversion
      retains the verified cost in Activity. A claimed charge without valid
      final evidence remains under review.
      [Bundled Worker](../tests/lab/gateway-workerd.ts) exercises four requests
      in two isolated accounts across three API styles.
      [CLI clients](../tests/lab/gateway-coding-clients.ts) check SSE, cached
      input, summary privacy and rejection after revocation.
      [Managed text parts](../tests/gateway-managed-contract.test.ts) must
      survive in order. Mixed media and unexpected fields leave the ledger
      untouched. Run the
      [four actual clients](../tests/lab/gateway-agent-engine.ts) with a
      32,768-token llama.cpp context, LiteSVM and direct Iroh. For each route
      check a visible answer, one dispatch and one signed charge.
      [Reconcile the usage](gateway-free-acceptance.md#gateway-clients-and-seller-routes)
      with Activity and the credit ledger. Revoke the key and forbid any second
      generation.
      [Mark prompts, tool payloads, keys, answers and errors](../tests/gateway-channel-routing.test.ts)
      and
      [inspect actual failure diagnostics](../tests/lab/managed-channel-local.ts),
      both account summaries, receipt response and local tables. Assert that the
      other account cannot see request IDs or key IDs. Distinguish missing
      counts, zero and positive reads in
      [usage rows](../tests/gateway-cache-activity.test.ts).
      [Chromium](../tests/lab/gateway-cache-view.ts) exercises Activity with
      local migrated data. Only measured input contributes to the cache rate.
      This checks the buyer console, separate from public network analytics.

## Transport and engine compatibility

- [x] **T01** Verified. Exercise old/old, new/old, old/new and new/new over
      Iroh. Keep legacy operation sequential and require positive negotiation
      for concurrency. For H196, compare the
      [negotiation vector](../tests/control-window-negotiation.test.ts) to the
      selected protocol and the request and offer digests. For H197, resolve
      Iroh from the [packaged buyer](../tests/desktop-iroh-bundle.test.ts) using
      the same exported build definition as the desktop journey. For H198, load
      the [spending limit](../tests/lab/desktop-continue-limit.test.ts) and
      [streaming chat](../tests/lab/desktop-chat-stream.test.ts) in a browser.
      Check the same rates with
      [seller costs](../tests/seller-offer-cost.test.ts). For H200, run the
      [Billing checks](../tests/lab/desktop-journey-checks.test.ts) with
      overlapping names, a closed row and a table with no actionable channels.
      Reject missing or duplicate rows and a difference of one atomic unit. In
      the [desktop journey](../tests/lab/desktop-journey.test.ts), verify the
      refund before selecting the seller again and require exactly one new
      generation with the expected charge. For H219, run the
      [draft journey](../tests/lab/desktop-journey-draft.test.ts). Holding Enter
      in quick actions must preserve the draft and generate nothing. Replacing
      it and sending a new question must generate once. From 10 simulated USDC,
      require 9.999992 total, 9 available and 0.999992 in the channel after
      spending eight atomic units. Allow up to 25 seconds for the balance to
      settle, then require zero still opening. In the
      [balance checks](../tests/lab/desktop-journey-checks.test.ts), reject a
      pending amount of even one atomic unit and a larger deposit even if the
      chain and display agree. Keep the end-of-step checks for double counting.
      For H201, cover Stop in the browser, require zero clicks while covered and
      one when reachable, then run
      [free stop and recovery](../tests/lab/desktop-journey-answers.test.ts).
      For H202, check
      [typed refusals](../tests/buyer-http-payment-diagnostics.test.ts) and
      [failure isolation](../tests/buyer-http-diagnostics.test.ts). For H203,
      hold an [owner close](../tests/buyer-seller-choice-meter-wait.test.ts)
      across a delayed profile read before requesting a fresh quote. Refuse a
      failed close or a missing refund amount, cancel one waiter without
      affecting another and let other sellers proceed. Reject a competing close
      during tokenizer preparation. Require
      [readable evidence](../tests/lab/desktop-journey-checks.test.ts) in the
      [desktop journey](../tests/lab/desktop-journey.test.ts) when selecting the
      same seller after a restart. Check for one generation, the exact wallet
      and channel totals and no new buyer busy refusal during reselection. For
      H204, move Stop by 120 pixels on pointer movement in the
      [browser checks](../tests/lab/desktop-journey-checks.test.ts). Require a
      single trusted click in the new position. Drop the click in a separate
      case and require a failure without a second press. In Electron, verify
      that the [free answer](../tests/lab/desktop-journey-answers.test.ts) stops
      at zero cost and the next question is answered. For a
      [stopped priced answer](../tests/lab/desktop-journey-deposit.test.ts),
      check the partial charge and the next answer from the same seller against
      the simulated ledger. Separately, verify
      [channel reopening](../tests/lab/desktop-journey.test.ts) after an owner
      close as described for H203. For H188, run the
      [local validator rollback](../tests/lab/gateway-cache-rollout.ts) and
      verify three price and usage combinations per stage. Check one deposit, 30
      approved calls and a 998,860 refund.
      [Protocol advertisement](../tests/batch-endpoint.test.ts) checks that both
      window and sequential profiles advertise top-ups and stops alongside the
      accepted execution protocols.
      [A mixed native endpoint](../tests/batch-window-mixed-native.test.ts)
      serves /4, /6 and /7 on one listener. Check width and identity on restart
      in the [registry](../tests/lab/seller-session-profiles-native.test.ts) and
      [saved buyer profile](../tests/buyer-window-compatibility.test.ts). Run
      `pnpm node-kit:check` after changing seller session modules. Existing
      sequential sessions can request cache reporting without a window upgrade.
      Test an incompatible /7 before admission and require Auto to consider only
      eligible alternatives. For the same pair, check
      [seller admission](../tests/seller-session-closing-admission.test.ts),
      [pool renewal](../tests/batch-pool-renewal.test.ts) and the
      [CLI round trip](../tests/lab/channel-apps.ts) across widths 1, 4, 2 and 1
      on the same buyer and seller identity. Require one deposit per generation
      and preserve prior charges. The four closes on the local VM with llama.cpp
      retained a cumulative 132 synthetic units. Compare each run to its own
      approvals. [Release proof](../tests/batch-window-release.test.ts) confirms
      that a plain response from an earlier peer cannot answer a targeted
      SNAPSHOT. Check the exact request, digest and channel before releasing any
      hold.
      [Signed profile selection](../tests/batch-window-negotiation.test.ts)
      covers a current buyer choosing versions 4, 6 and 7, accepting signed
      windows of 2, 32, 128 and 500, granting only one dispatch per matching
      live hold, rejecting 501 and refusing a profile change after opening.
      [Iroh version matrix](../tests/lab/channel-versions.ts) compiles both
      roles from beta 19 against current dependencies and crosses them with
      current peers. Verify sequential refusal while busy, explicit signed
      overlap and one deposit per channel. The intermediate reader accepts 32
      and rejects 33 and 500. This tests session code. Packaged installers
      remain a separate phase exit requirement.
      [Desktop CommonJS](../tests/desktop-iroh-bundle.test.ts) constructs an
      Iroh address using the native binding next to a temporary bundle.
      [HTTPS without Iroh](../tests/https-native-independence.test.ts) checks
      the buyer, seller and shared buyer load without reading that binding. The
      [released peer matrix](../tests/lab/channel-beta21.ts) checks all nine
      pairs across beta 21, beta 22 and the candidate with signed profiles,
      cache pricing and restart on the original sequential channel. Only two
      candidate peers negotiate a window. Both released readers must reject a
      windowed quote. Repeat the packaged reader checks against beta 21 with the
      public beta 22 artifacts and separately with the local builds. The
      [macOS CLI readers](../tests/lab/channel-cli-reader.ts) agree on one
      deposit of 10,000 and approvals of 80 with either journal writer. Report
      9,920 available to refund when open and no estimate when a third request
      is pending. Reading the pool cannot modify the journal.
      [Packaged Desktop buyers](../tests/lab/channel-desktop-reader.ts) use
      separate utility processes from each app archive. In both directions carry
      the channel count across restart, allow a smaller deposit on an empty pool
      and preserve open or pending files byte for byte. For H206, repeat the
      [packaged checks](../tests/lab/gateway-managed-workerd.ts) with separate
      copies of an open sequential pool after the Gateway's four approvals,
      before settlement. The CLI pair must match the seller, channel, exact
      usage and refund estimate. The Desktop pair must preserve that deposit in
      both directions. For H208, wait for the pool to stop and record the
      [first observed closure](../tests/buyer-channel-usage.test.ts). Repeat
      with the closed channel. The CLI must show the settled refund and original
      closure time. Desktop must allow a lower deposit. Compare all journal
      files before and after the packaged reads. Repeat with both price shapes.
      Keep readers separate from the peers that signed the approvals.
- [x] **T02** Verified. Interrupt Iroh and query through HTTPS, reverse
      direction and repeat with each transport alone. Preserve identity,
      receipts and terms. Never execute twice or take an unauthorized route. For
      H218, [replace the catalog](../tests/buyer-queued-discovery.test.ts) after
      a busy quote, while the previous listing is cached. Reject the old route,
      read the alternate page size on the next poll and check the signed Iroh or
      HTTPS destination. Replaying the old listing cannot reset the wait. An
      unrelated busy seller cannot trigger this read. In the
      [CLI queue](../tests/lab/cli-e2e-wait-for-turn.test.ts), hold a single
      slot for 20 seconds. Verify unchanged funds and one existing channel while
      waiting, then exactly one generation for the waiting buyer.
      [Both protocol directions](../tests/https-channel-switch.test.ts) cover
      interrupted output, lost acknowledgements and checkpoints, session/7
      negotiation and H45. For H193, resolve the test endpoint once per
      topology. Prove that the second execution reached the seller and left a
      pending checkpoint before recovery. Reject a changed address list, peer or
      HTTPS origin on an active window before another dial. Check three charges
      of 80 across both transports. The split request owns the ranges from 80 to
      112 and 192 to 240. Its sibling owns 112 to 192. Require one channel
      closing at 240.
      [Automatic recovery](../tests/transport-auto-recovery.test.ts) uses the
      signed index and the buyer destination resolver. A sole unavailable route
      cannot authorize the alternate. After an authorized route change keep two
      executions, four distinct approvals in five attempts, the original receipt
      for 80 and one deposit. Settle 112 and refund 9,888.
      [Independent buyers](../tests/https-multiple-buyers.test.ts) keep charges
      separate even with the same request ID.
      [Two listeners](../tests/https-seller-availability.test.ts) verify
      discovery and status when either listener retires.
      [Startup cleanup](../tests/https-startup-cleanup.test.ts) binds real HTTPS
      and Iroh listeners before the bridge starts. Inject a failed close and a
      delayed sibling close. Require both attempts to finish and preserve the
      original error. [Retirement](../tests/https-listener-lifecycle.test.ts)
      checks acceptance failure and a normal end before shutdown. Close only the
      retired endpoint and wait for its sibling during shutdown even when
      cleanup fails. The
      [native transport check](../tests/seller-model-transport-capacity.test.ts)
      verifies actual Iroh dials and rules out an accidental HTTPS fallback
      while using the production protocol list.
      [TLS and relay checks](../tests/seller-https-settings.test.ts) run
      independently. This proof uses local endpoints and synthetic balances.
- [ ] **T03** Partial. Exercise a controlled engine, Ollama, vLLM and an
      API-compatible service with text, streams, supported tools, long context
      and truncation. Validate capacity, cancellation and metering per profile.
      Refuse unsupported features before reservation.
      [Tool admission](../tests/session-window-tools.test.ts) refuses calls that
      require whole-response tools on a signed block window before connecting,
      funding or reserving. Tool choice none remains usable.
      [CLI and Electron](../tests/lab/channel-apps.ts) and
      [validator streams](../tests/lab/channel-local-blocks.ts) use Ollama,
      llama.cpp and optional CPU vLLM with synthetic meters. Separately,
      [two funded sellers](../tests/lab/model-switch-local.ts) check A → B → A
      with two node identities, two deposits, llama.cpp, Ollama and the local
      validator. Reuse the original A channel, verify the cumulative amount and
      reconcile both settlements. In single-deposit desktop journeys use
      [Auto](../tests/lab/desktop-journey-switch-auto.test.ts) and
      [Cheapest](../tests/lab/desktop-journey-switch-chosen.test.ts) with funds
      for one deposit. Switch A → B → C → A. On each turn check the receiving
      seller and the wallet total. This tests routing and accounting separately
      from model performance. Wait for the saved billing state, check the
      selected row at the pointer position and verify the wallet before and
      after every model change. The deliberate transaction delays in these
      journeys do not measure live network speed.
      [Local engine routes](../tests/lab/gateway-engine-transports.ts) use Qwen3
      on Ollama, llama.cpp and CPU vLLM. Check a complete response and a stream
      using separate Gateway keys on one deposit over Iroh, HTTPS and automatic
      selection on a dual seller. Recount input and separate customer credits
      from the signed gross cost. See the
      [shared buyer lab](managed-channel-lab.md#local-engine-routes).
      [Local seller offers](../tests/lab/seller-offers-local.ts) warm both
      engines, check per-model quotas and sign two variable byte-based charges
      on a local validator. The Qwen3 and Qwen2.5 llama.cpp profiles settled 430
      and 100 synthetic units with 999,570 and 999,900 returned respectively.
      Both ran alongside Qwen2.5 on Ollama.
      [Short text](../tests/lab/channel-engine-check.ts) requires a visible
      answer at the same 16-token cap as the cancellation scenario. Run with
      Qwen2.5 and Qwen3. Set the template switch before comparing a single
      engine with the three-engine recovery test.
      [Qwen3 native metering](../tests/lab/channel-qwen.ts) loads independent
      pinned tokenizers for buyer and seller with the `channel-qwen-engine.ts`
      helper. Only the coding client fixture raises the context for its system
      and tool definitions. The
      [native benchmark](../tests/lab/channel-benchmark.ts) shares
      `channel-qwen-session.ts` with that test and keeps the production
      checkpoint target for timing. Compare the uniform target against the
      shorter first block with the same response length. Keep snapshot admission
      and the authenticated window binding covered by the
      [native directory](../tests/batch-block-window-native.test.ts). Dispatch
      eight requests after warm-up. Require one deposit, no generic control
      query for their launches and ordinary admission for close. Check two
      concurrent text requests with a long context, reject overflow, and use a
      separate sequential session for tool calls. Require the local validator
      balances to match the recount. Require a known refund before testing
      conservation of the deposit. Check first-fragment cancellation and
      one-token truncation at the adapter. Verify unsupported reasoning, special
      tokens and context overflow before reservation. External providers and the
      complete cross-engine feature matrix remain open.
      [Paid serial rehearsal](../tests/lab/multiplychain-local.ts) compares one
      smoke and six independent prompts per path. Verify exact channel deltas
      and a local settlement. Check one 20,000-unit budget for the whole run.
      [Recover the receipts](../tests/lab/multiplychain-recovery.test.ts) after
      reopening both journals. Require seven matching pairs, the same channel,
      zero holds and the original buyer balance less the approved total. At 33
      input and 128 output tokens per request, reconcile 574 approved, 999,426
      returned and 1,999,426 in the buyer wallet. Require that outcome for
      final-only approvals, sequential blocks and the negotiated early prefix
      with one client. Record first visible text separately from whole-answer
      time and opening. The
      [CPU comparison](managed-channel-lab.md#cpu-profile-comparison) retains
      the variable baseline and its repeat. Check that
      [split UTF-16 pairs](../tests/buyer-sse-accounting.test.ts) still fit at
      the exact streaming byte limit.
      [Interleaved prices](../tests/batch-block-window-native.test.ts) cover
      discounted, undiscounted and zero-cost reads while another stream is
      paused. [Sealed prefixes](../tests/session-blocks-cache.test.ts) reject a
      stale total or a changed cached count at the same price. See
      [the benchmark procedure](managed-channel-lab.md#paid-benchmark) for scope
      and target-hardware requirements.

## Cross-case requirements

Before promotion, run 1,000 reproducible seeds of 200 actions covering
admission, send, ACK, cancellation, restart, recharge and close. Compare against
the independent ledger after every step and retain reduced failures as
regressions. Exercise all six completion orders for three requests and every R01
cut on both peers. The seeded schedules cover 1,000 × 200 actions with in-memory
peer restarts. The six signed completion orders separately use the disk journals
and a synthetic chain.
[C01, F02 and R02 together](../tests/lab/channel-local-blocks.ts) use one local
validator deposit per schedule with three native streams, a fourth interrupted
execution and a buyer restart. Check relative timing, balances, sequence numbers
and final states under both settlement orders. Repeat the crash cuts with
independently interrupted peers before promotion.
