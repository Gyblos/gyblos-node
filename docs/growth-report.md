# Growth report

This page covers `pnpm growth:report`, the operator command for the weekly
growth and retention report (issue #1487, part 1). It compares the network with
the January 2027 traction milestone. The command is private: it reads the
production D1 databases, so only the founder runs it against remote data. The
decision behind the GitHub account join is in
[ADR 0036](adr/0036-growth-report-account-join.md).

## What it reads

| Source                                                  | Database                   | Used for                                                                     |
| ------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| Collector (`apps/metrics-collector`, env `mainnet`)     | `gyblos-collector-mainnet` | completed answers by buyer node, seller node, payer wallet and week          |
| Buyer session issuer (`apps/buyer-auth`)                | `gyblos-buyer-auth`        | live buyer node to GitHub account links (`buyer_sessions`, expiry in future) |
| Free credits (`apps/free-credits`)                      | `gyblos-credits-mainnet`   | reported free uses by GitHub account and week                                |
| Discovery index (`apps/discovery-index`, env `mainnet`) | `gyblos-discovery-mainnet` | verified seller to GitHub claims, for seller exclusions                      |

Each source runs one read-only `SELECT` through `wrangler d1 execute`, with
`--remote` by default. Nothing is written, and no table is created or altered.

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
  The "Measurable differentiation" row reads `part 2` until the second part of
  #1487 measures it.
- A weekly table: new and active accounts, nodes, paying wallets and sellers.
- Account and node cohort tables: each cohort starts in its first-use week and
  shows the share still active in each of the following eight weeks. Weeks after
  the report week show `–`.
- Coverage lines: how many active nodes and accounts have a current link.
- A note under the milestones: account counts take completed answers only
  through live links, free uses count without a link, and node and paying-wallet
  counts come from receipts (see Limits).

The output contains labels, counts and percentages only. It never includes a
node ID, wallet, GitHub account ID, channel ID or endpoint.

## Definitions

- ISO week: Monday 00:00 UTC to the next Monday. The report covers the complete
  weeks before the run; its report week is the last complete one.
- Completed answer: a collector receipt with status `bilateral` or `seller-only`
  and outcome `completed`. This is the collector's headline rule.
- Free use: a free-credit reservation in state `reported`.
- Account activity: its reported free uses, plus the completed answers of nodes
  with a live link to it.
- Developer: an account or node with any activity in a complete week.
- Paying wallet: a payer wallet of a paid completed answer.
- Weekly user: active in at least 3 of the last 4 complete weeks.
- Independent seller: a seller with a completed answer in each of the last 2
  complete weeks.
- Targets (`GROWTH_TARGETS`): developers 30 to 50, paying buyers 10 to 15,
  weekly users at least 5, independent sellers 2 to 3.

## Exclusions

- A receipt is dropped entirely when its buyer node or paid payer wallet is
  excluded.
- A free use is dropped when its GitHub account is excluded.
- A link is dropped when its node or its account is excluded.
- A seller is not counted when its node is excluded, or when a verified claim
  names an excluded GitHub login (`githubLogins`). The seller's answers still
  count toward the activity of its buyers.

## Limits

- Retention: a link lapses 30 days after its last sign-in or refresh. Account
  activity from completed answers uses only live links, so an account cohort
  under-counts once its link lapses, and the developer and weekly-user counts by
  account can fall between runs. Free uses do not depend on links. Node and
  paying-wallet counts come from receipts and do not depend on links, and node
  cohorts stay complete because collector rows are kept.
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

## Tests

```sh
node --import tsx --test tooling/growth-report/*.test.ts
```

The integration test seeds a local D1 database with the real migrations and
synthetic rows in a temporary directory, then checks that the command matches
the expected scenario report. It never touches a remote database.
