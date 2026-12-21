# ADR 0038: Compare listed prices with reference prices in the private growth report

- Status: Proposed
- Date: 2026-12-21
- Owners: Gyblos maintainers

## Context

Issue #1487 asks whether Gyblos is measurably different from the market. Part 2
adds a per-model price comparison to the private growth report (ADR 0036). Three
choices are not obvious from the code: which price the report compares, which
reference it uses, and when a paid median counts as evidence.

The node charges a buyer the seller's price plus the protocol fee
(`PROTOCOL_FEE.bps`, 4%). It applies `grossAtomicPerMtok` once, when it builds
the offer that the catalog publishes and the quote, ceiling and charge use. A
paid receipt stores the same buyer prices in its pricing JSON. The discovery
index therefore lists buyer prices in atomic USDC per 1M tokens, and a reference
from another market is a buyer price too.

## Decision

- The report compares the buyer prices as stored, in the offers and receipts. It
  applies no protocol fee again, and it hardcodes no fee rate. Applying the fee
  in the report would count it twice.
- The primary comparison is the listed price per model: the lowest and the
  median of the active offers in the open catalog period. The rows are the
  models with an active paid offer in the index. The set is not kept in the code
  or the reference file, and paid answers attach to those rows without adding
  one. The paid median from receipts is secondary. It is shown only with at
  least five distinct paying wallets in the last four complete ISO weeks; below
  that the output reads `suppressed (<5 buyers)`.
- The reference is a committed, dated file,
  `tooling/growth-report/reference-prices.json`. Each entry names the Gyblos
  model ID, the OpenRouter slug, the input and output price per 1M tokens in
  USD, the date and the source URL. Changes go through a reviewed pull request.
  The command reads the file and never fetches a price.
- "The same model" means the same model and version. An entry is `matched` only
  when OpenRouter lists that exact model and version. Otherwise the entry is
  `no_exact_listing`, carries no price, and the report shows `no reference`. A
  nearest match is never used.
- The verification share is reported as not measured yet. No table or
  publication path is built here.
- The price section is private. It is printed only by the operator command and
  follows the same output rule as the rest of the report: labels, counts and
  prices only, with no node, wallet, account or endpoint identifier.

## Consequences

- A listed price from the discovery index is comparable with an OpenRouter
  listed price, because both are what a buyer pays for a token. The report does
  not reconstruct a price from the seller's net price, so it cannot count the
  fee twice or drop it.
- Both reference matches are exact. OpenRouter's model records name the Hugging
  Face model that `docs/configuration.md` cites for each Gyblos ID:
  `meta-llama/Llama-3.3-70B-Instruct` for `llama-3.3-70b`, listed as
  `meta-llama/llama-3.3-70b-instruct`, and `google/gemma-4-26B-A4B-it` for
  `gemma-4-26b`. The gemma entry names its dated snapshot,
  `google/gemma-4-26b-a4b-it-20260403`, so the version is explicit. A maintainer
  can still reject a match, and the entry then becomes `no_exact_listing`.
- `deepseek-v4.1-flash` has no reference. OpenRouter lists only the moving alias
  and dated snapshots, and the repository does not record the served version.
  The entry stays `no_exact_listing` until a maintainer names the served
  snapshot.
- The reference file is a snapshot. Each entry carries its date in the file, and
  the printed report does not show it, so the prices go stale as OpenRouter
  changes them.
- Listed prices are current offers, not sales. Paid medians are weighted by
  answers, not by tokens, and they count only paid completed answers from buyers
  and wallets that are not excluded.
- The five-buyer threshold keeps a single buyer's payments from setting a market
  price in the printed report.
