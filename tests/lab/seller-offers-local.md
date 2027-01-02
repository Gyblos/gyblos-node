# Local seller offers and channel settlement

This opt-in test starts its own Ollama, llama.cpp and Agave validator on loopback. It uses disposable accounts, a synthetic mint, the repository's channel program fixture and the in-process credits Worker with SQLite. No funded wallet, public RPC, engine credentials, download or cloud service is needed.

## Run

Use the repository's Node and installed dependencies, Python 3, and `ollama`, `llama-server` and `solana-test-validator` on PATH. Agave 3.1.13 works with the SPL Token program whose SHA-256 is pinned in [the validator fixture](offer-validator-local.ts). Supply a local Ollama model store containing `qwen2.5:0.5b` and a matching GGUF file. Keep ports 18498–18499, 18661, 18859–18860, 18918 and the validator range 18290–18490 available. Run from the repository root.

```sh
export OLLAMA_MODELS=/absolute/path/to/ollama/models
export GYBLOS_LAB_GGUF=/absolute/path/to/qwen2.5-0.5b-instruct.gguf
export GYBLOS_LAB_TOKEN=/absolute/path/to/spl_token.so
python3 - <<'PY'
import os, subprocess, tempfile
with tempfile.TemporaryDirectory(prefix="gyb-offers-") as home:
    env = {k: os.environ[k] for k in (
        "PATH", "OLLAMA_MODELS", "GYBLOS_LAB_GGUF", "GYBLOS_LAB_TOKEN"
    )}
    env.update(HOME=home, TMPDIR=home, GYBLOS_HOME=home + "/user",
               GYBLOS_LAB_HOME=home + "/lab")
    subprocess.run(["node", "--import", "tsx", "--test", "--test-reporter=tap",
                    "tests/lab/seller-offers-local.ts"], env=env, check=True)
PY
```

To exercise a mixed pair, keep Ollama on Qwen2.5 and point `GYBLOS_LAB_GGUF` at Qwen3-0.6B. The custom llama.cpp offer uses `thinking = "chat_template"` so its off setting also applies to the short readiness request. Both offers must become ready. A nonempty list of pending offer indices is a failure. Keep these runs separate and start each with a fresh validator.

## What a pass establishes

- Both engines warm through their OpenAI-compatible APIs. One free Ollama generation and one priced llama.cpp generation run together. The seller enforces one slot for the free offer, two for the priced offer, and two across both. Released slots become available again.
- A synthetic campaign uses a signed buyer request, the configured seller budget and a live llama.cpp reservation. A free listing and a priced listing with no budget both reject the grant before inference. A qualifying request creates one credit reservation and costs the quoted rates including the protocol fee. Replay incurs no extra charge. The campaign identity, quote, clock and character meter come from the test fixture.
- The validator receives a synthetic deposit of 1,000,000 units. Two sequential priced generations use the same payment channel. For this accounting test the buyer and seller independently count UTF-8 bytes at ten synthetic units per byte. The test checks signed cumulative approvals, a finalized settlement, the refund and all three balances. The observer pins the actual local genesis and maps it to the synthetic network label expected by the SDK. All RPC calls use loopback.

Use the assertions and TAP result to judge success. Generated lengths, synthetic charges and opening time vary. This test excludes remote transport, production token pricing, live campaign eligibility and public-chain settlement. Teardown stops and awaits the child processes before disposing the private homes and validator ledger.
