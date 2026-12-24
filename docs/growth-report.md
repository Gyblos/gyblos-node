# Growth report

This page covers `pnpm growth:report`, the operator command for the weekly
growth, retention and price report (issue #1487, parts 1 and 2). It compares the
network with the January 2027 traction milestone and with reference prices. The
command is private: it reads the production D1 databases, so only the founder
runs it against remote data. The decision behind the GitHub account join is in
[ADR 0036](adr/0036-growth-report-account-join.md), and the decision behind the
price comparison is in [ADR 0039](adr/0039-growth-report-price-comparison.md).

## What it reads

| Source                                                  | Database                   | Used for                                                                     |
| ------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| Collector (`apps/metrics-collector`, env `mainnet`)     | `gyblos-collector-mainnet` | completed answers by buyer node, seller node, payer wallet and week          |
| Buyer session issuer (`apps/buyer-auth`)                | `gyblos-buyer-auth`        | live buyer node to GitHub account links (`buyer_sessions`, expiry in future) |
| Free credits (`apps/free-credits`)                      | `gyblos-credits-mainnet`   | grant accounts and buyer nodes, positive uses by account and week            |
| Discovery index (`apps/discovery-index`, env `mainnet`) | `gyblos-discovery-mainnet` | verified seller to GitHub claims, for seller exclusions                      |

Each query is one read-only `SELECT` through `wrangler d1 execute`, with
`--remote` by default. Nothing is written, and no table is created or altered.
The price comparison adds two reads: the paid completed answers of the last four
complete weeks, with the buyer price stored in each receipt, from the collector,
and the active offers of the open catalog period, from the discovery index. Both
use the same exclusions as the rest of the report.

## Run it

The private inputs live outside the checkout. The command refuses paths inside
the repository.

1. `GYBLOS_GROWTH_EXCLUSIONS` names a JSON file with four arrays: `nodes` (64
   lowercase hex characters), `wallets` (base58 addresses), `githubAccounts`
   (numeric IDs as strings) and `githubLogins` (GitHub logins in the claim
   format, lowercase, at most 39 characters). Discovery claims store the login,
   so a seller is excluded by login. Use the arrays for test accounts and test
   nodes. The file may hold at most 64 KiB. The committed shape is
   [`tooling/growth-report/exclusions.example.json`](../tooling/growth-report/exclusions.example.json),
   which holds synthetic values only.
2. `GYBLOS_GROWTH_CREDITS_CONFIG` names a Wrangler configuration file outside
   the repository that declares the D1 database `gyblos-credits-mainnet`. Copy
   `apps/free-credits/wrangler.jsonc` and add the `d1_databases` entry with the
   production `database_id`. The Worker's own file does not declare the binding;
   see [Operator setup](free-credits.md#operator-setup).

```sh
GYBLOS_GROWTH_EXCLUSIONS=/secure/growth/exclusions.json \
GYBLOS_GROWTH_CREDITS_CONFIG=/secure/growth/credits.wrangler.jsonc \
pnpm growth:report
```

A remote run needs the founder's approval each time. The report prints only its
output. Wrangler's own messages are captured and never shown, so a failed run
prints one static line. To see Wrangler's error, rerun the same
`wrangler d1 execute` command by hand for that database. The exact SQL is in
`tooling/growth-report/sources.ts` and the Wrangler flags are built in `d1Rows`
in `tooling/growth-report/query.ts`.

`pnpm growth:report --local <persist-dir>` reads a local D1 directory with the
migrations applied. pnpm runs the command from the repository root, so a
relative directory is resolved from there. It is the path the tests use, with
synthetic rows only.

## Output

- A header with the last complete ISO week (Monday start, UTC).
- The milestone table: developers (accounts and nodes), paying wallets, weekly
  users (accounts and nodes) and independent sellers, each against its target.
  The "Measurable differentiation" row points to the price section and reads
  `verification share not measured yet`.
- A price section with one row per model: listings, listed lowest and median,
  the reference or `no reference`, the difference, and the paid median with its
  buyer count or `suppressed (<5 buyers)`. See Prices.
- A weekly table: new and active accounts, nodes, paying wallets and sellers.
- Account and node cohort tables: each cohort starts in its first-use week and
  shows the share still active in each of the following eight weeks. Weeks after
  the report week show `–`.
- Coverage lines: how many active nodes and accounts have a current link.
- A note under the milestones: account counts take completed answers only
  through live links, free uses count without a link, and node and paying-wallet
  counts come from receipts (see Limits).

The output contains labels, counts and percentages only. It never includes a
node ID, wallet, GitHub account ID or channel ID. A model label is checked
against the label pattern, which refuses node-ID-shaped and digit-only labels
but not every shape a hostname, a UUID or an all-lowercase base58 string can
take, so the operator checks the output before sharing it.

## Definitions

- ISO week: Monday 00:00 UTC to the next Monday. The report covers the complete
  weeks before the run; its report week is the last complete one.
- Completed answer: a collector receipt with status `bilateral` or `seller-only`
  and outcome `completed`. This is the collector's headline rule.
- Free use: a free-credit reservation in state `reported` with positive actual
  cost. A full refund does not count as activity.
- Account activity: its reported free uses, plus the completed answers of nodes
  with a live link to it.
- Developer: an account or node with any activity in a complete week.
- Paying wallet: a payer wallet of a paid completed answer. Exclude answers from
  a welcome grant node or any node currently linked to a grantee, even before
  the first use and after expiry. Apply the same rule to paid price statistics.
  Keep those answers in account, seller and node activity.
- Weekly user: active in at least 3 of the last 4 complete weeks.
- Independent seller: a seller with a completed answer in each of the last 2
  complete weeks.
- Targets (`GROWTH_TARGETS`): developers 30 to 50, paying buyers 10 to 15,
  weekly users at least 5, independent sellers 2 to 3.

## Prices

The price section shows what each model costs a buyer and how that compares with
OpenRouter's listed price. It is private, like the rest of the report.

- Buyer price: what a buyer pays. The node publishes it in each offer and writes
  it into each receipt, as the seller's price plus the protocol fee with
  `grossAtomicPerMtok`, so the stored values already include the fee. The report
  uses them as stored and applies no fee again. Prices are atomic USDC per 1M
  output tokens, and the report prints them in USD.
- Rows: one per model that has an active paid offer in the open catalog period,
  read from the discovery index. The set of models comes from the index, not
  from a list in the code or the reference file. Paid answers attach to those
  rows, and a model with paid answers but no active offer has no row.
- Listed lowest and median: over the active offers of the open catalog period.
  An offer is active when its catalog and presence are live, its catalog is not
  withdrawn, and its price is above zero. Free offers are not listed prices.
  Offers from excluded nodes, and from sellers whose verified GitHub login is
  excluded, are dropped. The median of an even count is the rounded-down mean of
  the two middle values.
- Paid median: the weighted median of the buyer price over paid completed
  answers in the last four complete ISO weeks, weighted by answers. Answers from
  excluded buyers, sellers and wallets are dropped. It is printed only with at
  least five distinct paying wallets. Below that the cell reads
  `suppressed (<5 buyers)`.
- Difference: the listed median against the reference's output price, in tenths
  of a percent, for example `+31.6%`. It is printed only for a matched
  reference.

## Reference prices

`tooling/growth-report/reference-prices.json` holds one entry per model that the
report compares. Each entry has the Gyblos model ID, the OpenRouter slug, the
input and output price per 1M tokens in USD, the date, the source URL and, for a
match, the basis of the match. An entry is `matched` when OpenRouter's record
names the same model and version, with the basis given below. It is
`no_exact_listing` when it does not, and then it carries no price and the report
prints `no reference`. A nearest match is never used. The decision is in
[ADR 0039](adr/0039-growth-report-price-comparison.md).

A matched entry is checked against OpenRouter's model record for the version.
Its `openRouterId` is the record's `canonical_slug`, which includes the date for
a dated snapshot; `meta-llama/llama-3.3-70b-instruct` has no date in its record.
`sourceUrl` is the OpenRouter page for the record's `id`, the alias. `basis` is
`hugging-face-card` when the repo cites a Hugging Face card for the Gyblos ID
and the record's `hugging_face_id` is that card. It is
`name-and-hugging-face-id` when the repo cites no card, and the match rests on
the model name and the record's `hugging_face_id`. `glm-5.3` and `qwen4-35b-a3b`
are matched that second way. The identity basis for each entry is in
[ADR 0039](adr/0039-growth-report-price-comparison.md).

- The file changes only through a reviewed pull request, with each price copied
  from OpenRouter's public listing on the date given. The command reads it at
  each run and refuses an entry that does not match the schema: the model ID
  must match the label pattern `GROWTH_REPORT.modelIdPattern`, so an ID the
  mainnet index names, such as `qwen4-35b-a3b`, is accepted. The source must be
  https, the date must be a calendar date, prices have at most six decimals, a
  matched entry carries one of the two bases above, and a model appears once.
- It is a dated snapshot. Update it when the comparison is reviewed and record
  the new date.

## Verification share

Not measured yet. The command has no verification table and no publication path,
so the milestone row says so. Adding one needs a separate change.

## Exclusions

- A receipt is dropped entirely when its buyer node or paid payer wallet is
  excluded.
- A free use is dropped when its GitHub account is excluded.
- A link is dropped when its node or its account is excluded.
- A seller is not counted when its node is excluded, or when a verified claim
  names an excluded GitHub login (`githubLogins`). The seller's answers still
  count toward the activity of its buyers. The price section applies the same
  seller rule to listings and paid answers.
- The [seller probe](seller-probe.md) is not a real user. Add every probe
  NodeId, current and retired, to `nodes`, and the GitHub account its device
  login uses to `githubAccounts`, so its sign-in links and any of its data are
  dropped. The collector already keeps its receipts out of real use.

## Limits

- Retention: a link lapses 30 days after its last sign-in or refresh. Account
  activity from completed answers uses only live links, so an account cohort
  under-counts once its link lapses, and the developer and weekly-user counts by
  account can fall between runs. Free uses do not depend on links. Grant nodes
  remain identifiable from claims. Other nodes lose that association when the
  link lapses, which can change paying-wallet counts. Node cohorts stay complete
  because collector rows are kept.
- Attribution: a link has no creation time, so a live link credits the node's
  whole history, including answers given before the sign-in. A buyer who signs
  in on day 30 has the node's earlier answers counted for that account.
- Ownership: the report trusts the buyer session issuer's node-to-account links.
  The issuer does not prove that the account holder controls the node. A GitHub
  account can therefore credit another node's completed answers to itself in the
  account counts (developers, weekly users and account cohorts). The report
  prints only aggregates, so this is a distortion of the counts, not a
  disclosure. That gap is in the issuer, outside this command, and this change
  does not fix it.
- No history: the command keeps no snapshot. Each run is computed from the
  current tables, so counts can change between runs as links lapse or exclusions
  change.
- A node with several current links counts toward each of its accounts.
- Free uses are counted per account and completed answers per node. The two
  developer counts are reported side by side and are not added.
- Prices: listed prices are current offers, not sales, and each offer counts
  once whatever its traffic. Paid medians use the buyer price stored in each
  answer in the window, and are not weighted by tokens. That stored price can
  include a promo discount on the quote, while listed prices are undiscounted
  offer prices. A reference is a dated snapshot. The same-version test and the
  basis are made per entry against the cited record. The command checks neither;
  it checks only that the basis is one of the two values.
- Rows: a listing whose model ID does not match the label pattern is dropped
  without a count. A row exists when any seller has an active paid offer, and
  paid answers attach to it by model. Paid answers from a seller whose offer was
  later withdrawn still count toward that row's paid median.

## Tests

```sh
node --import tsx --test tooling/growth-report/*.test.ts
```

The integration test seeds a local D1 database with the real migrations and
synthetic rows in a temporary directory, including discovery offers and priced
receipts, then checks that the command matches the expected scenario report and
its price rows. The price tests cover the stored buyer prices, the medians, the
five-buyer rule, the reference parser and the printed price section. It never
touches a remote database.
