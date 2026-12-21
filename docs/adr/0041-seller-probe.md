# ADR 0041: Probe free offers from a Gyblos-run buyer and publish its figures apart from real use

- Status: Proposed
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

Issue #1469 publishes per-seller performance from real use: decode speed from
seller-signed receipts (ADR 0033) and the end-to-end time to first text from
buyer observations (ADR 0038). A seller without traffic has no figures at all,
so a buyer cannot compare it. Scope item 2 of #1469 asks for a Gyblos-run prober
that asks every listed free seller a fixed short question on a schedule and
records the same figures, marked as probe data.

Two constraints shape it. A seller that can tell the probe from a real buyer can
serve the probe faster than everyone else, so nothing a seller sees may identify
the probe. And probe traffic must never mix into the real-use figures: requests,
buyers, success, latency and speed describe what real buyers got.

## Decision

A Gyblos-run buyer probes free offers, and the collector, which alone is told
its NodeIds, keeps its figures apart from real use.

**The prober.** A separate app, `apps/seller-probe`, runs by hand with `--once`.
It reads the discovery index for listed free offers and asks each seller and
model one short question, streaming, with reasoning off and an output limit of
64 tokens. One run sends at most one probe per seller and model, and never more
than a hard cap per run. A seller that refuses with its daily, per-buyer or
capacity limit is skipped without a retry. It composes the buyer's free
execution with its own key in its own home and uploads its observations and
receipts through the standard uploader, so its requests look like any buyer's:
nothing in a request, quote, receipt or upload marks it as a probe. Running it
on a schedule (once an hour) on an operator machine is a later operational step
that needs founder approval.

**No wallet and no payment path.** The probe's home (`seller-probe/` in the
product home) holds only the node key and the role file: no `buyer.json`. The
buyer address that quotes carry belongs to a key generated in memory, never
exported or written, and dropped when setup ends (`setupRole` with
`walletFree`). Its selection settings are free-only (zero budget and price
ceilings, no automatic paid offers), it lists only offers priced zero, and it
refuses any quote with a price or budget above zero before execution, so nothing
is sent and nothing could sign. A run refuses a home that holds a wallet file.

**The question.** The operator writes the question to `question.txt` in the
probe's home; the repository holds none. The app sends it only to the probed
sellers and never prints, uploads or puts it in diagnostics: its output is
counts and static codes.

**The buyer package boundary.**
`only-buyer-executables-import-the-buyer-package` lets only the buyer
executables import `@gyblos/buyer`. The probe is one: it must run the buyer's
free selection and execution unchanged so its requests look like any buyer's,
and a copy would drift from them. The rule's path now allows exactly
`apps/seller-probe/`; any other new app still fails, and a tooling test checks
both. A second rule, `seller-probe-imports-no-paid-modules`, lets the probe
import from the buyer and node packages only the free, session and setup modules
it uses and nothing from a `payments-*` package, so a paid module needs a
reviewed change to that list. It checks direct imports; the run-time refusal
above still covers whatever those modules load. The probe sends nothing on chain
and never uses the role's RPC (open discovery checks seller identities through
the identity RPC, as for any buyer), so `init` skips the RPC genesis check a
paying buyer runs.

**The probe identity.** The probe key lives in the probe's home and is rotated
weekly: the operator moves the probe's buyer directory aside and runs
`pnpm seller-probe init`, which creates a new key and prints its NodeId. The
operator adds the new NodeId to the collector configuration before the next run
and keeps every retired NodeId configured for at least 31 days, the longest a
receipt can arrive late (30 days plus an hour of clock skew).

**Signing in.** Sellers quote only buyers with a node-bound GitHub session, so
the probe signs in like any buyer: after each `init` the founder runs the
existing buyer device login against the probe's home with a GitHub account
Gyblos controls, and `--once` sends the node-bound access token through the
buyer's session code. A seller sees only that credential (issuer, audience, the
probe NodeId and its validity), never the account, so the login does not mark
the probe. The account is an operational choice made at deploy time; the
repository names none. The growth report excludes the probe's NodeIds and that
account. A quote refused for a missing or expired session is its own outcome,
and a run that completed no probe does not report success.

**Labeling in the collector.** The collector reads the probe NodeIds from the
Worker secret `COLLECTOR_SELLER_PROBE_NODE_IDS`, a comma-separated list the
operator sets. The repository holds no real value, and public docs do not name
them. While it is unset, nothing is probe data. At ingest:

- a buyer observation upload signed by a configured probe NodeId is stored in
  `collector_probe_observations`, never in `collector_observations`;
- any other observation that names a configured probe NodeId as its buyer (the
  seller's own events about a probe request) is not stored;
- a receipt that names a configured probe NodeId as its buyer is not stored,
  whichever side uploads it.

Each such upload gets the same answer as a stored one (`accepted` counts every
item), so the answer does not tell an uploader which NodeIds probe. The
collector as a whole does not hide it: a seller that signs a receipt naming a
NodeId it suspects and then watches its own public counts, or times the answer,
can confirm that guess. The signed envelope is kept as for any upload.

Only an upload whose envelope signature verifies for a configured NodeId becomes
probe data, so probe figures cannot be forged without the probe key. A real
buyer's data changes only if the operator lists its NodeId; nothing an uploader
sends can relabel a buyer. A seller that learns a probe NodeId can only make its
own claims about probe requests disappear.

**Probe figures.** The collector aggregates the probe table per seller, model,
variant and quantization, per UTC hour and per UTC day: completed and failed
probes, the end-to-end time to first text (as ADR 0038), and the buyer-measured
decode speed, time per output token and tokens per second, from the probe's own
`first_token` and `completed` events. The seller answer, for a day range and for
a window, adds a `probe` list with one entry per model the probe reached, apart
from `models`: real-use models keep their cap, order and envelope, and a model
only the probe reached never appears there with empty real-use sides. The
network and models answers do not change. The explorer labels the figures
"probe".

## Consequences

- Real-use figures exclude probe traffic completely: its receipts never reach
  request counts, buyers, tokens, success, latency or speed, and neither the
  probe's observations nor the seller's events about probe requests reach the
  observed figures or unserved demand.
- Probe figures come from one Gyblos-run machine and network. They describe that
  vantage point, not every buyer's, and the docs say so.
- The question is private but repeats every hour, so a seller that sees the same
  text from a new buyer each hour can still guess it is the probe and serve it
  faster or refuse it; the operator can change the question. A refusal adds
  nothing to probe figures, so a seller that refuses the probe shows no probe
  data rather than poor figures.
- A seller learns a probe NodeId from the probe's requests and could serve it
  faster until the next rotation. A seller with little traffic could also notice
  that a served request is missing from its public counts. Weekly rotation
  limits both; probe figures are evidence, not verification.
- Each probed seller pays for it: one short request per model per run, up to 64
  output tokens, one of its distinct free buyers per day for each probe NodeId,
  and that share of its free daily tokens. The seller guide states this.
- The secret must be set before the first probe run, or probe traffic counts as
  real use. Setting it, rotating the key and scheduling runs are operator steps
  outside the repository.
- Migrations add the probe table and its hourly and daily aggregates; nothing
  changes the protocol, signed receipts or telemetry fields.

## Alternatives considered

- **A public list of probe NodeIds.** Rejected: a seller could spot the probe
  and serve it faster.
- **A probe marker in the request, receipt or upload.** Rejected: it changes the
  protocol and shows the seller which requests are probes.
- **Keeping probe rows in the shared tables and filtering every aggregate.**
  Rejected: every present and future query would need the filter, and one missed
  query would mix probe traffic into real use.
- **Merging probe figures into the real-use ones.** Rejected: they describe a
  single Gyblos vantage point, not real buyers.
