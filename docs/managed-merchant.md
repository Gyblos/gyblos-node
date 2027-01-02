# Operate a shared buyer and an HTTPS seller

Use this path for a seller who can run a small Gyblos process beside an
OpenAI-compatible Chat Completions service. The seller keeps its engine and its
provider credential. The operator keeps a private, funded buyer. The two use a
reusable Gyblos payment channel and exchange inference over HTTPS. The public
customer endpoint is still `POST /v1/chat/completions`.

For other setups, follow the
[native connector](gateway.md#configure-a-shared-buyer) for an existing Gyblos
seller or [connect a provider](gateway.md) for BYOK. An API vendor that only
accepts its own API key needs a party to run the seller process and own the
channel. Pointing the buyer directly at a vendor's `/v1/chat/completions` URL
cannot settle a channel.

## Try this without funds

Use the [workspace toolchain](../CONTRIBUTING.md). The tests use temporary
private homes, synthetic signers, simulated RPC results and a local HTTP server.
Keep all production environment variables out of the test process.

```sh
pnpm install --frozen-lockfile
node --import tsx --test --test-concurrency=1 tests/gateway-merchant-flow.test.ts tests/gateway-merchant-recovery.test.ts tests/gateway-merchant-accounts.test.ts tests/gateway-usdc.test.ts
```

The tests cover parallel streams, separate accounts, interrupted reservations,
loss of an approval acknowledgement, receipt recovery and channel close. The
200-line test synchronizes a simulated engine, completes lines in reverse order
and verifies one deposit, one authorization and the remaining refund. It
measures neither GPU capacity nor public network latency.

## Agree on one route

Start with one seller, one model, capacity one and low exposure. Measure
response times, tool compatibility, reported usage, context limits and errors on
that seller's engine before increasing concurrency. The two native processes
need persistent private storage. The operator must authorize the seller, prices,
maximum exposure, funding and deployment before any live use.

1. Use a separate owner-only absolute home on each side. Initialize only the
   [buyer role](buyer-init.md) on the operator's host and only the
   [seller role](running-a-node.md#seller-init) on the seller's host. Back up
   each private home separately. The merchant runtime rejects a default product
   home, a checkout-local home, a shared role home and a second process using
   the same lock. Never run a desktop, a regular node or multiple replicas
   against the same merchant storage.
2. Agree out of band on the public identity, role addresses, token prices,
   deposit, channel lifetime and engine capabilities. Keep the token signing
   keys, private wallets, role backups, RPC credentials and journals on their
   respective hosts. The Worker never receives those values.
3. Agree on two independent random connection secrets. The Worker and buyer
   share the bridge secret. Only the buyer and seller share the merchant token.
   Use at least 32 random bytes encoded as hex for each and configure them
   through a secret manager. Keep the seller's upstream API key separate.
4. Configure the [Worker and funding methods](gateway.md#managed-inference).
   Start with credits disabled. Use separate approval for the production
   bindings, remote migrations, treasury funding and the first paid request.

### Shared native settings

| Variable                 | Value                                                                    |
| ------------------------ | ------------------------------------------------------------------------ |
| `GATEWAY_MERCHANT_ROLE`  | `buyer` on the operator host, `seller` on the other host                 |
| `GATEWAY_MERCHANT_HOME`  | The existing dedicated role home, distinct from `GYBLOS_HOME`            |
| `GATEWAY_MERCHANT_TERMS` | One JSON object, identical on both hosts for the lifetime of the channel |
| `GATEWAY_MERCHANT_OFFER` | The single agreed price and capacity object below                        |
| `GATEWAY_MERCHANT_TOKEN` | The private buyer-to-seller credential                                   |

The terms have exactly the fields of
[`PaymentSessionTerms`](../packages/protocol/src/payment-session.ts). Use the
network constants from [the network catalog](../packages/config/src/network.ts)
and the policy from
[session configuration](../packages/config/src/batch-session.ts).

| Fields                        | Source and limits                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `buyerNodeId`, `sellerNodeId` | The two distinct node identities, each 64 lowercase hexadecimal characters                                                                       |
| `buyer`, `owner`, `payTo`     | The operator's payer address and the seller's owner and payout addresses. Set `payTo` equal to `owner`                                           |
| `feePayer`, `authorizer`      | The seller's facilitator and authorizer addresses                                                                                                |
| `network`, `mint`             | `MAINNET` and `MAINNET_USDC`                                                                                                                     |
| `treasury`, `protocolFeeBps`  | The configured Gyblos mainnet fee treasury and `PROTOCOL_FEE.bps`                                                                                |
| `depositAtomic`               | A decimal string from `"10000"` to `"1000000"` in micro-USDC                                                                                     |
| `expiresAt`                   | A fixed Unix timestamp in milliseconds, at least five minutes and at most 23 hours 50 minutes ahead for a fresh generation. Allow for clock skew |
| `withdrawDelaySeconds`        | `900`                                                                                                                                            |

The payer, owner, facilitator, authorizer and treasury must be distinct. Use a
trusted clock on both hosts. Reuse the exact same terms when restarting either
process. A fresh expiry is a change of agreement.

An example `GATEWAY_MERCHANT_OFFER` follows. The two price strings are the
seller's net micro-USDC per million tokens. The batch limit covers the aggregate
channel reservation, including the protocol fee. It cannot exceed the configured
deposit.

```json
{
  "model": "qwen3-0.6b",
  "inputAtomicPerMtok": "60000",
  "outputAtomicPerMtok": "600000",
  "maxInputTokens": 4096,
  "maxOutputTokens": 1024,
  "capacity": 8,
  "maxBatchAtomic": "50000"
}
```

The Worker secret `MANAGED_BUYERS` is a JSON array. For this seller set `seller`
to `sellerNodeId`, `secret` to the bridge secret, `transport` to `"https"` and
`capacity` to the same value as above. In `models` put one object containing
`model`, both prices, both token limits and an `alias` such as `small-chat`. The
public model ID becomes `managed/small-chat`. Additional sellers can offer the
same alias with identical model and price parameters. The Worker limits new
admissions to each seller separately.

## Connect the seller

Set `GATEWAY_MERCHANT_PORT` to an unused loopback port. Set
`GATEWAY_MERCHANT_ENGINE` to a JSON object with `endpoint` and `upstreamModel`.
Optionally include `apiKey` in the secret manager. The endpoint must use HTTPS
or literal loopback HTTP and end in `/chat/completions`. For example, a seller
running a compatible local server could use the following settings.

```json
{
  "endpoint": "http://127.0.0.1:8000/v1/chat/completions",
  "upstreamModel": "qwen3-0.6b"
}
```

Set `upstreamModel` to the exact ID the server accepts and returns. The engine
can be vLLM, Ollama's OpenAI-compatible endpoint, llama.cpp or another server
implementing this response contract. Test the specific model and server version.
The adapter requires a single completion, a supported finish reason and
trustworthy final token counts. Streams must report usage and end with `[DONE]`.
Missing or incompatible evidence can freeze the current batch. The adapter
cannot verify the identity of a remote model or independently prove how many
tokens its operator processed. Set conservative input limits and test the
seller's tokenizer. The gateway validates chat options before reserving credit,
but it cannot know the exact prompt token count before execution.

If the prompt is longer than `maxInputTokens`, the customer pays for that limit
and no more, and the receipt reports the limit as the input count. Set the
engine's context to `maxInputTokens` plus the output limit to refuse longer
prompts instead. Output over the requested limit is capped the same way. The
seller sends that limit as `max_tokens`, or as `max_completion_tokens` only to
`api.openai.com`, so use an engine that honors it.

A customer's own request must not freeze a batch. An answer with usage is always
charged, even if it is empty or its tool calls are cut, invalid or not allowed
by the request. The seller leaves out those tool calls. If the engine refuses a
request with `400`, `413`, `422` or `429`, as a status or as the first event of
a stream, the seller releases it without charge. In a stream that event must
come before any chunk and carry the code as a number in `error.code`. See
[ADR 0119](adr/0119-customer-requests-cannot-freeze-a-seller.md).

Two cases still need review and stop the seller:

- Any other engine error, including `403` from a provider that moderates
  content. Check that your engine answers invalid input with one of those codes,
  not with `500`.
- An answer that does not finish within 225 seconds. Measure the engine's speed
  with every slot of `capacity` busy, and set `maxOutputTokens` to what it can
  generate well within that time. For example, 4,096 tokens need at least 19
  tokens per second for each request.

Serve the merchant process behind a TLS reverse proxy restricted to the
operator. Forward only authenticated POST requests on the exact routes below.
Preserve the bearer header. Rewrite `Host` to the loopback listener, disable
request replay, redirects, response buffering and body logging, and allow
streaming connections for the full inference timeout. Keep the upstream engine
private. Do not publish the role directory or the local buyer API.

## Connect the operator

Set `GATEWAY_ORIGIN` to the Worker console's HTTPS origin, `GATEWAY_TOKEN` to
the unique bridge secret and `GATEWAY_MERCHANT_ORIGIN` to the seller's HTTPS
origin with no path, query or trailing slash. The buyer derives the bridge ID
from the seller node ID and advertises its agreed capacity. Do not supply
`GATEWAY_ACCOUNT`, free-model settings, native delegated-key settings or seller
engine credentials.

With authorized production settings, run the following command on each side
under a supervisor. Start the seller first.

```sh
pnpm --filter @gyblos/gateway merchant
```

Starting a fresh process does not open a new deposit. Recovery can resume an
existing payment. The first admitted purchase checks the agreement and opens a
channel from the operator's wallet. A customer's top-up can never trigger this
operation on its own.

## Trace a purchase

1. The Worker validates the user key and model permissions, reserves the maximum
   retail cost in D1 and issues a fresh request ID. It sends the buyer a model,
   prices, ceiling, request ID and chat input. Customer wallet keys and account
   secrets are absent. A caller can supply `Idempotency-Key` and
   `X-Gyblos-Session`. These keys have different purposes, duplicate detection
   and seller preference respectively.
2. The buyer accumulates a short window of ready work and splits it at the batch
   exposure limit. One batch occupies the channel. Its ordered manifest binds
   the prior cumulative amount, request IDs, digests and line ceilings. The two
   parties persist their intents before execution.
3. The seller verifies each line and calls the engine in parallel up to the
   configured capacity of 1 to 200. The buyer independently checks the response,
   computes the price for each usage record and compares the seller's invoice. A
   streaming customer can receive content before the final charge.
4. The buyer signs one cumulative approval. After acknowledgement it returns one
   receipt per line. The Worker checks ownership, the selected model, line,
   prices, usage and ceiling. It charges once and releases the rest of each
   reservation. The caller receives the model response and `x-request-id`. A
   batch approval records an amount the seller can claim when settling.

A live merchant completion can relay the engine's
`usage.prompt_tokens_details.cached_tokens` in JSON or the terminal stream
frame. This count is included in `prompt_tokens`. The HTTPS merchant contract
uses the ordinary input rate for every input token. The channel approves the
same total whether the count is missing, zero or positive. The optional count is
observational and stays out of the signed invoice. The private merchant SQLite
journal retains this single optional integer with the completed line. On open,
each process checks its existing journal identity and adds a nullable column to
older journals in a local transaction. This does not migrate a Worker database.
Keep the same private paths and reserve disk space for the change.

After restart the buyer can return the original count for an acknowledged line
without replaying the request. A measured zero survives. A missing, invalid or
out-of-range count, a historical line without the column or a line that was
never sent provides no measurement. Never infer a discount or a cache hit from
the amount. See the [recovery checks](../tests/gateway-merchant-cache.test.ts).

With the example prices, an answer with 25 input and 128 output tokens costs 83
micro-USD in service credits and approves 82 micro-USDC on the channel. At the
maximum 4,096 input and 1,024 output tokens, reserve 911 micro-USD and 895
micro-USDC. Those two amounts follow
[separate calculations](gateway.md#charge-a-request-and-reconcile-the-seller).
Network costs, fiat settlement and payment disputes remain the operator's
responsibility.

### Private seller interface

These routes exist on the seller listener only. Use JSON bodies and the agreed
merchant bearer token. They are separate from the public Worker API.

| Relative POST path      | Operation                                                                       |
| ----------------------- | ------------------------------------------------------------------------------- |
| `/v1/merchant/snapshot` | Compare the terms and offer and return the existing channel snapshot if present |
| `/v1/merchant/open`     | Open or confirm the same native payment session                                 |
| `/v1/merchant/reserve`  | Reserve the ordered batch ceiling                                               |
| `/v1/merchant/execute`  | Execute a single bound line and stream or return JSON                           |
| `/v1/merchant/finish`   | Obtain the verified per-line invoice or reconcile a provably untouched batch    |
| `/v1/merchant/approve`  | Verify and acknowledge the cumulative voucher                                   |
| `/v1/merchant/close`    | Settle the existing channel if it has no pending work                           |

## Recover and close

- Preserve both native journals and both merchant SQLite journals on durable
  local storage. A process lock, pending operation or committed deposit is
  evidence. Never remove one to force a restart. Keep clocks and storage
  healthy.
- If the reservation handshake was interrupted before any line started, the
  peers can reconcile an untouched batch at zero. If an invoice or
  acknowledgement was lost, the buyer can recover it from the recorded totals.
  Each completed line retains the model ID and finish reason in its private
  journal. A recovered receipt must match the original model, request ID,
  seller, token limits, rates and reservation. These paths never resend the
  inference.
- An incomplete line after possible execution blocks that seller and delays
  every line in the batch. The Worker checks up to 12 pending HTTPS receipts
  every two minutes. It keeps the original price and hold until proof arrives.
  Other sellers stay independent. Missing usage, out-of-band work or unresolved
  evidence requires investigation. Consult [payment recovery](recovery.md).
- Stop accepting new work and drain the buyer before closing. Keep the seller
  online. With explicit authorization, run
  `pnpm --filter @gyblos/gateway merchant close` on the buyer host using its
  original settings. The buyer checks the resulting settlement through its own
  RPC. If confirmation is pending, preserve the state and reconcile before
  funding a replacement.
- A seller can close independently after draining and stopping its daemon. With
  explicit authorization, run the same command on the seller host with
  `GATEWAY_MERCHANT_ROLE=seller`, the original `GATEWAY_MERCHANT_HOME` and
  `GATEWAY_MERCHANT_TERMS`. This requires the seller's native credentials and
  RPC access. The engine, bridge and buyer can be offline. The channel must be
  open, with an existing journal, zero reserved and no pending work. Never
  repeat a close in progress. The buyer must reconcile on-chain before reusing
  any funds. If the seller closed after an acknowledgement was lost, the buyer
  can confirm the original approved batch from a matching final settlement. Both
  the channel ID and cumulative charge must agree with the local evidence. A
  proven charge can have an unknown refund. When the channel account is gone and
  the distribution cannot be verified, the signed total alone cannot confirm the
  batch. Keep the journal and reconcile again when the distribution is
  available. A reservation with no execution started can be declined at its
  unchanged starting total. A settlement alone cannot resolve partial work or an
  unknown line.
- This pilot uses one fixed agreement per private home. It never rotates,
  increases the deposit or refills an exhausted channel automatically. Account
  for each outstanding voucher and refund before provisioning a new generation.
  A seller can receive less than the channel charge because the native protocol
  fee is settled with that channel.
