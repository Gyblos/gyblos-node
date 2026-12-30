# Concurrency load

`pnpm lab:concurrency` runs several simultaneous buyers against one real seller
process and one engine, and checks that every answer, token count and receipt
belongs to the right buyer. It is a contributor tool: it uses the offline CLI
end-to-end rig (local index, local payment-channel program, temporary homes),
needs no funded wallet and never appears on the docs site.

A small recording proxy sits between the seller and the engine. It is the
reference for what the engine returned and for how many requests really ran at
the same time.

## Run it

Without a real engine, a paced synthetic one is used:

```sh
pnpm lab:concurrency --payment mixed --buyers 5 --rounds 3
```

| Option                  | Meaning                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--engine`              | `paced` (default), `openai` (vLLM, SGLang and similar) or `ollama`.                                                                     |
| `--engine-url`          | Address of the real engine, for example `http://127.0.0.1:8000/v1`.                                                                     |
| `--tokenizer`           | Directory with the pinned Qwen3 `tokenizer.json` and `tokenizer_config.json`; real engines need it.                                     |
| `--payment`             | `free`, `paid`, or `mixed` (odd buyers pay). Ollama serves one offer, so it cannot be mixed.                                            |
| `--buyers`              | Buyers asking at the same time.                                                                                                         |
| `--rounds`              | Requests per buyer, one after another.                                                                                                  |
| `--limit`               | Writes `[limits] max_concurrent_requests`. Omit it to measure the default.                                                              |
| `--cold`                | Skip the first question, so all buyers open channels together.                                                                          |
| `--requests-per-minute` | Writes `[limits] requests_per_minute`. All buyers here share one address, and this also raises the cap on connections from one address. |
| `--max-tokens`          | Answer length.                                                                                                                          |
| `--prompt-words`        | Extra words in each prompt.                                                                                                             |
| `--context-tokens`      | Context declared by the offer.                                                                                                          |
| `--paced-ms`            | Time between tokens of the synthetic engine.                                                                                            |

Each buyer first asks once, alone, which opens its payment channel. The measured
part starts after that. With `--cold` there is no first question, so every buyer
opens its channel at the same time. After the load each buyer asks once more,
alone: `afterLoad` shows how long that took and what the buyer still had
reserved. The result is JSON on standard output.

One run may last up to four hours; after that the local identity registry stops
and buyers lose the seller.

## Real engines

The seller accepts a plain HTTP engine only on loopback. On Linux, run the
engine on the host. With Docker, start the engine first and run the tool in a
container that shares its network (`--network container:<engine>`), with Node
and the repository's dependencies installed for Linux. The engine's container
needs IPv6 loopback, because the rig listens on it:

```sh
docker run -d --name load-vllm --shm-size=1g \
  --sysctl net.ipv6.conf.all.disable_ipv6=0 \
  --sysctl net.ipv6.conf.lo.disable_ipv6=0 \
  -e VLLM_CPU_KVCACHE_SPACE=2 \
  vllm/vllm-openai-cpu:v0.35.0 --model Qwen/Qwen3-0.6B --enforce-eager \
  --max-model-len 4096 --dtype float32 --host 127.0.0.1 --port 8000
```

`--dtype float32` is required on a CPU without `bf16`: with the default type the
CPU build exits on its first request. For Ollama, set `OLLAMA_NUM_PARALLEL` to
at least the limit being measured.

## Read the result

- `problems`: the names of the checks below that found something, plus
  `nothingAnswered`, `notRecovered` (a buyer without an answer after the load)
  and `stillReserved` (a buyer that ends with a reservation or an unresolved
  channel). It must be empty; otherwise the command exits with 1.
  `limitExceeded` needs `--limit`.
- `errors`, `warmupErrors`: refusals and failures of the measured questions and
  of the first question of each buyer, by code.
- `enginePeak`: the most requests the engine had at the same time.
- `firstTextMs`, `tokensPerSecond`: as seen by the buyers.
- `seller`: peak memory and the longest event loop delay during the load.
- `checks.textMismatches`: answers whose text is not the engine's text for that
  request. Any entry means answers were crossed or altered.
- `checks.tokenDifferences`: requests whose token counts differ from the
  engine's. It is not a problem by itself: the seller recounts some models with
  its own tokenizer.
- `checks.limitExceeded`: the engine had more requests at once than `--limit`.
- `checks.receiptsMissing`, `checks.receiptsWithoutAnswer`: answers without a
  seller receipt for that buyer with the same counts, and receipts without an
  answer.
- `checks.channelTotalsWrong`: buyers whose channel total is not the sum of
  their charges.
- `charges`: compares every question, including the one before and the one after
  the load, with the engine's calls and with the seller's own receipts. It lists
  refused requests that still reached the engine, requests served twice, answers
  without their charge, charges without an answer, and channels whose charges do
  not add up one after another. All lists must be empty.
- `services.requests` lists the outcome, elapsed time, cancellation time, input
  and cache counts and verified amount for each distinct signed request. This
  includes warmup and recovery. Missing measurements and unconfirmed amounts are
  null. The collector checks signatures before counting a charge.
- `services.summary` counts requests with measured and unknown cache reads
  separately. `verifiedAtomic` sums amounts agreed by both peers.
  `openDepositsAtomic` counts each open channel balance once. The report accepts
  up to 10,000 samples across receipts, balances and optional local events. See
  [service comparisons](network-compatibility-services.md).
- `transactionsDuringLoad`: transactions sent to the local chain while the load
  ran.
- `diagnostics`: warnings and errors in the seller's and the buyers' own logs,
  by code.
- `loginRenewalFailures`: test logins that could not be renewed. Long runs with
  failures here are not valid evidence.
- `hostLoad`: load average of the host before and after the load. In Docker on a
  Mac this is the virtual machine's load, so note the Mac's own load too.

Speeds measured on a CPU, or on a machine doing other work, prove that the
requests are handled correctly. They say nothing about the speed of a GPU.
