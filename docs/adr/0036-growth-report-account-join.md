# ADR 0036: Join buyer accounts to usage in a private growth report

- Status: Proposed
- Date: 2026-12-20
- Owners: Gyblos maintainers

## Context

Issue #1487 asks for a weekly growth and retention view against the January 2027
traction milestone: 30 to 50 developers, 10 to 15 paying buyers, at least five
weekly users and two to three independent sellers.

Usage is recorded in two places that do not share an identity. Collector
receipts name a buyer node, not a person. Free-credit reservations name the
GitHub account that claimed the grant, not a node. Counting developers, weekly
users and cohorts needs one identity across both. The only stored link between a
buyer node and a GitHub account is the buyer session issuer's `buyer_sessions`
table (ADR 0025). The issuer keeps the account ID server-side so it can revoke
access. Nothing has read it for analytics, so this is a new purpose.

The link's retention limits what the report can show. The issuer keeps a row for
30 days after its last issue or refresh (`BUYER_AUTH_LIMITS.refreshMs`) and
deletes it on logout or in the 15-minute cron once it has expired. It keeps no
history table. Collector rows and free-credit rows are not deleted by code.
Node-level cohorts are therefore complete. Account activity that comes from
receipts depends on links that may have lapsed.

## Decision

Add a private operator command, `pnpm growth:report` (`tooling/growth-report`).
It reads four D1 databases read-only: the collector, the buyer session issuer,
the free-credits Worker and the discovery index. It may join a buyer node to a
GitHub account through `buyer_sessions` rows whose expiry is still in the
future, and it uses that join for one purpose: counting developers, weekly
users, paying wallets, independent sellers and cohorts.

The output is aggregates only: counts and percentages per ISO week, the
milestone table and coverage counts. The command never prints or stores a node
ID, wallet, GitHub account ID, channel ID or endpoint, and its errors are static
messages.

- The exclusion list (nodes, wallets, GitHub accounts and GitHub logins, for
  test activity) lives in a private file outside the repository, named by
  `GYBLOS_GROWTH_EXCLUSIONS`. The credits Wrangler configuration lives outside
  the repository too, named by `GYBLOS_GROWTH_CREDITS_CONFIG`. Only a synthetic
  example is committed.
- The query path accepts one read-only `SELECT` and refuses anything else.
  Remote runs need founder approval. Agents run only the local mode, with
  synthetic rows.
- No Worker route, public data, explorer, collector or receipt uses the join,
  and no product package or app imports `tooling/growth-report`.

## Consequences

- Node-level cohorts are complete because collector receipts are kept.
- Account activity follows the current link only. A node whose link has lapsed
  stops adding to its account, so later weeks of an account cohort can
  under-count. The report does not reconstruct past links. A node with several
  current links counts toward each of its accounts.
- A link has no creation time, so a live link credits the node's whole history,
  including answers given before the sign-in. The join cannot start at sign-in.
- Seller exclusions match the GitHub login that a discovery claim stores. The
  account IDs in buyer links and free credits are numeric, so the exclusion file
  names logins separately (`githubLogins`).
- The join trusts the issuer's node-to-account links. The issuer does not prove
  that the account holder controls the node, so a wrong link would credit
  another node's answers to an account. That gap is in the issuer and is not
  decided here.
- Free-credit uses count against the GitHub account that claimed the grant,
  without a link. Developer counts by account and by node are reported side by
  side and are not added together.
- The join is a new use of account identifiers. `reference/data-and-privacy`
  describes it, and the public output stays free of identifiers.
- Account cohorts longer than 30 days would need a durable identity link (node,
  account, first and last seen). That is a separate privacy decision, and this
  record does not make it.
