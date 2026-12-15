# Scenario transcripts

`pnpm lab:scenario` runs one payment-session flow over the offline lab rig and
writes a reviewable JSONL transcript. `pnpm lab:screenshots` captures the
desktop web preview for review. Both are contributor tools: they run locally,
need no funded wallet, and never appear on the docs site.

## Scenario transcripts

```sh
pnpm lab:scenario list
pnpm lab:scenario list --find crash
pnpm lab:scenario happy-path
pnpm lab:scenario recover-after-crash --jsonl /tmp/recover.jsonl
```

`list` prints the scenario map: name, behaviour, entry point, files it exercises
and the expected final journal state. `--find` filters that map by behaviour,
entry, file or name, so a flow is found by what it does rather than by its
prose.

Running a scenario composes the same offline rig as the CLI end-to-end suites:
real seller daemon processes, a synthetic OpenAI-compatible engine, the native
payment-channel program behind a local LiteSVM JSON-RPC server, the in-process
discovery index and native Iroh on loopback with an ephemeral unfunded signer.
Every home is a fresh temporary directory passed as `GYBLOS_HOME`; no network,
devnet, Docker or real `.local/` is used. The rig stays in
`tests/support/scenario` because the standalone payment packages it loads are
test-only under the repository boundary rules; `lab/tools/scenario` is the
launcher and owns the command surface.

By default the transcript goes to a new temporary directory and the command
prints its path plus a summary. `--jsonl <path>` writes it where asked.

### The five scenarios

| Name                     | What it shows                                                              | Final journal                            |
| ------------------------ | -------------------------------------------------------------------------- | ---------------------------------------- |
| `happy-path`             | One paid request opens a deposit, streams from the fake engine, charges 8. | open, cumulative 8, deposit 1000000      |
| `renew-before-expiry`    | An exhausted channel is settled and replaced in the same request.          | open on a new channel, cumulative 728    |
| `settle-partial`         | An interactive chat turn settles early and refunds the unused deposit.     | closed, cumulative 8, refunded 999992    |
| `recover-after-crash`    | A buyer killed while the seller settles recovers through `buyer withdraw`. | closed, cumulative 1456, refunded 8544   |
| `uncertain-blocks-calls` | An uncertain settle refuses later requests unsent across a buyer restart.  | channel row stays uncertain, no new send |

The last two hold the refusal and crash paths the ordinary happy transcript
cannot show.

### Transcript records

One JSON object per line. Every record carries `seq` (monotonic) and `t`
(monotonic virtual milliseconds), then a `kind`:

- `run`: scenario name, tool version and the wall-clock start. This is the only
  line two runs may differ on.
- `step`: a named point in the flow.
- `http`: method, route, status and SHA-256 digests of the request body and the
  response body.
- `journal`: one buyer channel row before and after, plus `changed` with the
  before/after value of every field that moved.
- `chain`: a synthetic count of transactions sent since the previous mark
  (deposit, settle, withdraw). Signatures are never recorded.
- `diagnostic`: the content-free owner code, component, operation, phase, level
  and outcome from the role diagnostics log.

The transcript is deterministic. The clock is virtual and only moves on named
steps and explicit clock advances, identifiers are replaced by stable aliases in
first-seen order, and digests are taken over canonical JSON with identifiers and
clock-like numbers aliased. Two consecutive runs of the same scenario produce
identical lines apart from the `run` line. Wall time, ports, keys and chain
signatures never appear.

### Limits

This is local composition evidence. It is not a live-chain, deployed-program,
real-engine or power-loss acceptance, and it makes no payment. Native transport
cases need the pinned Iroh binding and IPv6 loopback; where either is missing
the run fails rather than skipping. Treat a transcript as what the local rig
observed, not as production proof.

## Desktop screenshots

```sh
pnpm lab:screenshots
pnpm lab:screenshots --screen payments --out /tmp/preview-shots
```

The command builds the web preview from the current desktop renderer and
captures each preview screen at two viewports (1440 and 720 wide) in both themes
over headless Chrome's DevTools protocol (`Page.captureScreenshot`). Files are
written as `<screen>-<viewport>-<theme>.png`; the command prints the output
directory and the file list. It needs a Chrome/Chromium binary, found through
`CHROME_BIN` or `google-chrome` on `PATH`. Screens are `chat`, `connections`,
`models`, `applications`, `activity`, `payments` and `settings`.

Screenshots show synthetic preview data only. They are review material for a UI
proposal and never authorize porting a proposal into the desktop app.
