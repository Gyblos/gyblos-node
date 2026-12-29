---
name: gyblos-setup
description: Connect OpenCode, Claude Code, Codex or Pi to Gyblos, a peer-to-peer market for AI inference, from the terminal. Use when the person asks to install, connect, check or disconnect Gyblos.
---

# Set up Gyblos for a coding agent

Gyblos runs a small server on the person's computer that speaks the OpenAI and Anthropic APIs. This skill
installs it, creates an API key with a limit and connects one coding tool. It starts with free models, which
need no wallet funds.

Speak to the person in their language. Run one step at a time and stop when a step fails.

## Rules

- Before you start, tell the person that the seller who answers a request can read it, including any code
  their tool sends. Continue only if they accept that.
- Never read, copy or change files in `~/.gyblos`. They hold the wallet and a token without a spending limit.
- Never print an API key, put it in the chat or write it into a project. Use the private file from step 4.
- Never raise a limit, turn on paid models, move funds or sign a withdrawal. The person runs those commands.
- Don't use `sudo`. If a global npm install needs it, show the person the error and let them decide.
- If a payment is in doubt, don't delete files or repeat the request. Show the person the message.

## 1. Choose the path

Ask which tool to connect: OpenCode (`opencode`), Claude Code (`claude`), Codex (`codex`) or Pi (`pi`).

If the person uses the Gyblos desktop app, stop here. Tell them to open **Connect agents**, choose the tool and
press its **Connect** button. The app runs its own buyer, so it needs none of the steps below.

These commands are for macOS (Apple Silicon) and Linux (x64 or arm64, glibc). On Windows, stop here too and
give the person the link to their tool's guide, under **More help**.

## 2. Install and set up

```sh
npm install -g gyblos
gyblos buyer init --json
```

`init` creates a buyer for Solana mainnet that uses free models only. If `detail.code` is `BUYER_INIT_EXISTS`, the
person already has a buyer: keep it and continue. For any other failure, stop and show them the message.

## 3. Ask the person to sign in and start the buyer

Ask the person to run these two commands in their own terminal and leave the second one open:

- `gyblos buyer login`: they enter the code at GitHub and confirm their account.
- `gyblos buyer start`: it serves `http://127.0.0.1:4031`, on this computer only.

Wait until they say it is running. Then check:

```sh
gyblos buyer whoami --json
gyblos buyer doctor --online --json
```

Continue when `data.signedIn` is `true` and no entry in `data.checks` has the status `FAIL`. With free models
only, a warning about the balance is expected. If a buyer with paid models on fails only the balance or RPC check,
tell the person: free models can still answer.

## 4. Create a key for free models

Replace `opencode` with the chosen tool in every command from here on. The key goes to a private file and only
its ID is printed.

```sh
mkdir -p -m 700 ~/.gyblos-keys
if [ -e ~/.gyblos-keys/opencode ]; then
  echo "A key file already exists. No key was created."
else
  gyblos buyer keys create opencode --limit 0 --json | node -e '
const fs = require("fs");
let reply;
try { reply = JSON.parse(fs.readFileSync(0, "utf8")); } catch {}
if (!reply?.ok) { console.error(reply?.message ?? "Unexpected reply. No key was saved."); process.exit(1); }
fs.writeFileSync(process.argv[1], reply.data.secret, { mode: 0o600, flag: "wx" });
console.log("Key saved. ID: " + reply.data.id);
' ~/.gyblos-keys/opencode
fi
```

If a key file already exists, don't use it: that key may be revoked or allowed to spend. Run this step
again with another name, such as `opencode-2`, for both the key and the file, and use that file in the steps below.

## 5. Connect the tool

```sh
gyblos buyer agent opencode --write --token-env GYBLOS_API_KEY
```

Apart from one OpenCode setting, it changes only the Gyblos part of the tool's settings. It keeps a copy of the
previous file with the suffix `.before-gyblos`. In OpenCode it also turns off automatic conversation titles, which
would be extra requests. If it refuses the file, run it without `--write` and show the person what to add.

For `claude`, leave out `--write`. The command changes no file: it prints the lines the person runs in the
shell where they start Claude Code.

If the buyer already had paid models on, the settings also list models that this key can't use. They answer
with a 404.

## 6. Test it

```sh
export GYBLOS_API_KEY="$(cat ~/.gyblos-keys/opencode)"
curl -sS http://127.0.0.1:4031/v1/models -H "Authorization: Bearer $GYBLOS_API_KEY"
```

Pick a model `id` from that list, put it in place of `MODEL_ID` and ask one question:

```sh
export GYBLOS_API_KEY="$(cat ~/.gyblos-keys/opencode)"
curl -sS http://127.0.0.1:4031/v1/chat/completions \
  -H "Authorization: Bearer $GYBLOS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"MODEL_ID","messages":[{"role":"user","content":"Reply with the word ready."}]}'
```

A 503 means that no seller can answer right now. Say so and try another model from the list once. Don't
repeat the request in a loop.

## 7. Hand over

Tell the person:

- the model that answered, that they should choose that one in the tool, and that this key can use free models only;
- to run `export GYBLOS_API_KEY="$(cat ~/.gyblos-keys/opencode)"` in the shell where they start the tool;
- how to start it:
  - OpenCode: `opencode`, then `/models`.
  - Claude Code: the lines from step 5, then `claude --model <model>`.
  - Codex: `codex --profile gyblos-<model>`, with a profile name from step 5.
  - Pi: `pi`, then `/model`.
- that `gyblos buyer start` must stay open while they use it.

## If the person wants paid models

Paid answers spend real USDC. Explain the steps in
https://docs.gyblos.com/markdown/en/buyers/command-line.md and let the person run them:

1. Send USDC to the address that `gyblos buyer wallet address` prints.
2. Stop the buyer. Set the most one answer may cost with `gyblos buyer max <usdc>`, and the highest prices with
   `gyblos buyer auto <input> <output>`, in USDC per million tokens. Start the buyer again.
3. Download the public file that counts tokens: `gyblos buyer setup` for Qwen3 models, or
   `gyblos tokenizer --model <id>` for the other models that the guide names.
4. Create a key with a total limit, `gyblos buyer keys create <name> --limit <usdc>`. The limit can't be raised
   later.

`gyblos buyer keys list --json` shows what each key has spent.

## Disconnect

1. Find the key's ID with `gyblos buyer keys list --json` and run `gyblos buyer keys revoke <id>`.
2. Delete that key's file in `~/.gyblos-keys`.
3. Follow **Disconnect** in the tool's guide below to remove what Gyblos added to its settings. Ask before you restore the `.before-gyblos` copy: it
   undoes every later change to that file.

## More help

- OpenCode: https://docs.gyblos.com/markdown/en/buyers/opencode.md
- Claude Code: https://docs.gyblos.com/markdown/en/buyers/claude-code.md
- Codex: https://docs.gyblos.com/markdown/en/buyers/codex.md
- Pi: https://docs.gyblos.com/markdown/en/buyers/pi.md
- Every page: https://docs.gyblos.com/llms.txt
