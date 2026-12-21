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
network, checking that the role's RPC serves it, and prints
`{"ok":true,"nodeId":"<NodeId>"}`. Add that NodeId to the collector secret
`COLLECTOR_SELLER_PROBE_NODE_IDS` before the first run; until the secret lists
it, probe traffic counts as real use.

Write the question to `$GYBLOS_HOME/seller-probe/question.txt` (at most 2,048
bytes; surrounding whitespace is trimmed) with mode `0600`. Keep it out of the
repository, issues and chat. The probe sends it only to the probed sellers and
never prints, uploads or logs it.

## Run

```sh
pnpm seller-probe --once
```

One run reads the discovery index, lists every offer priced zero with reasoning
`off`, and asks each seller and model the question once: streaming, reasoning
off, at most 64 output tokens, at most 40 probes per run. A seller that refuses
with its daily, per-buyer or capacity limit is skipped without a retry. A quote
with any price or budget above zero is refused before anything is sent. The run
uploads its receipts and observations through the standard uploader, so
`GYBLOS_OBSERVATIONS=off` refuses the run (`OBSERVATIONS_OFF`).

It prints counts only:

```json
{
  "ok": true,
  "targets": 12,
  "completed": 10,
  "limited": 1,
  "unavailable": 1,
  "failed": 0,
  "paidRefused": 0
}
```

`limited` is a limit refusal, `unavailable` a seller that could not be selected
or quoted, `failed` any other error and `paidRefused` a priced quote. A failure
prints `{"ok":false,"code":"<CODE>"}` with a static code from
`apps/seller-probe/src/constants.ts` and exits 1.

## Rotate the identity

Rotate weekly. Move `$GYBLOS_HOME/seller-probe/buyer/` aside after its last run
has finished, run `pnpm seller-probe init --network <network>` again and add the
new NodeId to `COLLECTOR_SELLER_PROBE_NODE_IDS`. Keep every retired NodeId in
the secret for at least 31 days, the longest a receipt can arrive late, then
delete the old directory.
