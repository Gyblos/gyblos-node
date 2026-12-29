# Compatibility checks for services and API clients

Use these checks before updating a buyer, seller, credits service or receipt
collector. They cover the current client contracts and outstanding obligations.
They do not enable a new execution profile or change the price on a signed
offer.

## Buyer API

- [x] Replay the [versioned exchanges](../tests/buyer-api-vectors.test.ts)
      against the loopback handler. Keep the status version, routes, HTTP errors
      and access rules for
      [delegated keys](../tests/buyer-api-key-http.test.ts).
- [x] Reopen a [v1 key ledger](../tests/buyer-client-compatibility.test.ts) with
      approved spending and a pending hold. Check the key format, digest, scope
      and remaining limit. Recovery still blocks unresolved spending.
- [x] Compare complete and streamed tool calls on Chat Completions, Responses
      and Anthropic Messages. Check event order, the final usage and the result
      of disconnecting midstream. A disconnect cancels the one dispatched
      operation. The [client tests](../tests/buyer-client-compatibility.test.ts)
      cover missing, zero and positive cache counts.

The
[usage guide](https://docs.gyblos.com/en/reference/local-buyer-api#cache-reads)
defines which counts to add. Earlier Responses builds supplied a zero even when
they had no measurement. Update readers to accept an absent details object
before relying on measured cache reads. Neither a local counter nor a client
response authorizes a charge.

## Credits and receipts

- [x] Replay the original signed credit use, reservation and report under their
      v2 domains. Reopen the
      [credits Worker](../tests/free-credit-compatibility.test.ts) against the
      same SQLite-backed D1 state. A lost reservation reply leaves one hold. A
      lost report reply and a repeated report leave one final charge. A report
      with an unsigned extra count cannot release that hold. Check that the
      buyer key spends and reserves zero wallet units.
- [x] Preserve the [free](../tests/receipt-upload-vectors.test.ts) and
      [paid](../tests/receipt-upload-v2-vectors.test.ts) receipt uploads.
      Exercise
      [retry after collector failure](../tests/receipt-uploader.test.ts),
      [either reporting order](../tests/metrics-collector.test.ts) and
      [conflict handling](../tests/metrics-collector-storage.test.ts).
- [x] Compare [service evidence](../tests/lab/service-evidence.test.ts) before
      and after a replay. Verify signatures, deduplicate by seller, buyer and
      request, and retain elapsed times for cancellations. The report excludes
      content, identities, request IDs, signatures and wallet addresses.

Keep readers for outstanding reservations and receipts during an upgrade.
Introduce a new signed format only after its receiving service supports it. If
the result of a reservation is unknown, preserve the hold and reconcile that
use. Never retry a promotional request against the buyer's wallet.

## Compare two reports

The [load driver](lab-concurrency.md) includes each request once across warmup,
load and recovery. The signed fixture below adds the buyer's matching
attestation and then repeats both uploads. The other request is free. Both
receipts omit cache measurements.

| Observation                      | Requests | Cancellations | Total ms | Cache measured | Verified units |     Open deposit |
| -------------------------------- | -------: | ------------: | -------: | -------------: | -------------: | ---------------: |
| Seller alone on the paid request |        2 |             0 |       80 |         0 of 2 |              0 | 9007199254740993 |
| Agreement and replay             |        2 |             0 |       80 |         0 of 2 |             70 | 9007199254740993 |

The report uses decimal strings for amounts. Agreement confirms the two
signatures and the stated amount. Confirm settlement separately with the channel
balance and refund. Compare runs for the same synthetic network and asset only.
An optional local terminal event can supply a missing cache measurement when its
input total matches the receipt. A signed count takes precedence.

## Optional local engine and validator check

The [loopback test](../tests/lab/service-apis-local.ts) serves all three API
streams through the buyer HTTP handler with a test executor connected to
llama.cpp. It uses a disposable payment channel on Agave, one synthetic unit per
input or output token and ephemeral receipt signers. It compares the stream
counts with the engine, repeats the signed receipts with the local cache
observations, then checks a finalized settlement and the refund. The validator
fixture pins its local genesis and maps it to the SDK's synthetic network label.
This check excludes remote transport, production pricing and public-chain
payments.

Use the repository's Node version, installed dependencies, Python 3,
`llama-server` and `solana-test-validator` on PATH. Supply a local GGUF model
such as Qwen2.5 0.5B Instruct and the SPL Token binary whose digest is pinned in
the [validator fixture](../tests/lab/offer-validator-local.ts). Keep ports
18498, 18661, 18859–18860, 18918 and 18290–18490 free. Run from the checkout
with the two file paths set in the environment.

```sh
python3 - <<'PY'
import os, subprocess, tempfile
with tempfile.TemporaryDirectory(prefix="gyb-services-") as home:
    env = {k: os.environ[k] for k in ("PATH", "GYBLOS_LAB_GGUF", "GYBLOS_LAB_TOKEN")}
    env.update(HOME=home, TMPDIR=home, GYBLOS_HOME=home + "/user",
               GYBLOS_LAB_HOME=home + "/lab")
    subprocess.run(["node", "--import", "tsx", "--test", "--test-reporter=tap",
                    "tests/lab/service-apis-local.ts"], env=env, check=True)
PY
```

Read the TAP assertions and the printed `before`, `after` and `change`
summaries. Replay must leave the request count and verified amount unchanged.
Reported cache coverage depends on the engine. A missing count stays unknown.
