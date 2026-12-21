# Seller probe

`apps/seller-probe` is the Gyblos-run buyer that asks free offers one short
question, so that sellers with little traffic still have figures. The design,
including why its NodeIds stay private and how the collector keeps its figures
apart from real use, is [ADR 0041](adr/0041-seller-probe.md); the collector side
is [Seller probe](metrics-collector.md#seller-probe). This page is the operator
procedure. Running the probe against real sellers, on a schedule or not, needs
founder approval.

## Home

The probe has its own home, `seller-probe/` in the product home
(`packages/config/src/home-seller-probe.ts`), used as the product home for its
own buyer role:

```text
$GYBLOS_HOME/seller-probe/
  question.txt          the private question, written by the operator
  buyer/
    node.key            the probe identity
    role.json           its NodeId and a buyer address with no stored key
    config.toml         free-only selection with open discovery
    github-session.json its node-bound GitHub session, after login
```

The home holds no wallet: `init` writes no `buyer.json`, and `--once` refuses a
home that has one (`WALLET_PRESENT`). The buyer address in `role.json` belongs
to a key generated in memory and never written, so nothing in the home can sign
a payment.

## Set up

```sh
pnpm seller-probe init --network mainnet
```

`init` creates the probe identity and the free-only selection settings for that
network, with no chain read since the probe never pays, and prints
`{"ok":true,"nodeId":"<NodeId>"}`. Add that NodeId to the collector secret
`COLLECTOR_SELLER_PROBE_NODE_IDS` before the first run; until the secret lists
it, probe traffic counts as real use.

Sellers quote only buyers with a node-bound GitHub session, so the probe signs
in like any buyer, with the existing buyer login run against the probe's home:

```sh
GYBLOS_HOME=<product home>/seller-probe pnpm gyblos buyer login
```

`<product home>` is the `GYBLOS_HOME` the probe runs with (`.local/gyblos` in a
checkout when unset).

The founder runs this device login, with a GitHub account Gyblos controls, after
each `init`. Sellers see only the node-bound credential (issuer, audience, the
probe NodeId and its validity), never the account. The session renews itself for
30 days of use; `--once` refuses to start without a valid one
(`LOGIN_REQUIRED`). Add the probe's NodeIds and that GitHub account to the
growth report exclusions ([growth-report.md](growth-report.md#exclusions)).

Write the question to `$GYBLOS_HOME/seller-probe/question.txt` (at most 2,048
bytes; surrounding whitespace is trimmed). It must be a regular file owned by
the operator's account, with mode `0600` and a single link; the probe opens it
without following links and otherwise refuses it (`QUESTION_INVALID`). Keep it
out of the repository, issues and chat. The probe sends it only to the probed
sellers and never prints, uploads or logs it.

## Run

```sh
pnpm seller-probe --once
```

One run reads the discovery index, lists every offer priced zero with reasoning
`off`, and asks each seller and model the question once: streaming, reasoning
off, at most 64 output tokens, at most 40 probes per run. With more than 40
offers, each run starts at a random offer of the sorted list and takes the next
40, wrapping at the end, so in every run each offer has the same chance of being
probed whenever the run starts. Each selection looks up the probed seller first.
Run it at most once an hour: the code does not enforce this, and the seller
guide promises it. A seller that refuses with its daily, per-buyer or capacity
limit is skipped without a retry. A quote with any price or budget above zero is
refused before anything is sent. The run uploads its receipts and observations
through the standard uploader, so `GYBLOS_OBSERVATIONS=off` refuses the run
(`OBSERVATIONS_OFF`). From a checkout the uploader has no collector by default:
set `GYBLOS_COLLECTOR_URL` to the network's collector
(`https://collector-mainnet.gyblos.com/v1` on mainnet), otherwise the run
refuses (`COLLECTOR_MISSING`).

A run that completed at least one probe prints its counts on stdout and exits 0:

```json
{
  "ok": true,
  "targets": 12,
  "completed": 10,
  "limited": 1,
  "unavailable": 1,
  "failed": 0,
  "paidRefused": 0,
  "authRequired": 0
}
```

`limited` is a daily, per-buyer or capacity refusal of the request,
`unavailable` a seller that could not be found, selected or quoted (including a
quote refused as busy), `failed` any other error, `paidRefused` a priced quote
and `authRequired` a quote refused because the probe sent no buyer session or
its own session had lapsed; an expired seller readiness or offer counts as
`unavailable`. A run that completed nothing prints the same counts on stderr
with `"ok":false` and exits 1: its code is `AUTH_REQUIRED` when every probe was
refused for its session, otherwise `NO_PROBE_COMPLETED`. Any other failure
prints `{"ok":false,"code":"<CODE>"}` with a static code from
`apps/seller-probe/src/constants.ts` and exits 1; `RUN_TIMEOUT` means the run
reached its one-hour limit. If closing the session, the receipt uploader, the
endpoint or telemetry fails, the run first prints a content-free `seller-probe`
diagnostic record with `CLEANUP_FAILED`; a run that had already failed keeps its
own code, and one that had succeeded ends with `INTERNAL`, since its uploads may
not have finished ([diagnostics](diagnostics.md)).

## Rotate the identity

Rotate weekly. Move `$GYBLOS_HOME/seller-probe/buyer/` aside after its last run
has finished; receipts that run could not upload stay in its `receipts/` store
and are not sent after the move, run
`pnpm seller-probe init --network <network>` and the buyer login again, and add
the new NodeId to `COLLECTOR_SELLER_PROBE_NODE_IDS`. Keep every retired NodeId
in the secret for at least 31 days, the longest a receipt can arrive late, then
delete the old directory.
