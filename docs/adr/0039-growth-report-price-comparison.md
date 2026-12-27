# ADR 0039: Compare listed prices with reference prices in the private growth report

- Status: Proposed
- Date: 2026-12-21, amended 2026-12-23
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
  USD, the date, the source URL and, for a match, its basis: a Hugging Face card
  the repo cites, or the model name with the record's Hugging Face ID. Changes
  go through a reviewed pull request. The command reads the file and never
  fetches a price. The model ID is the ID the mainnet index serves. The file is
  not checked against the protocol catalog, because the index names its own
  models, such as `qwen4-35b-a3b`; the ID must match the label pattern
  `GROWTH_REPORT.modelIdPattern`.
- "The same model" means the same model and version. An entry is `matched` only
  when OpenRouter's record names that version, and the record names the model
  through a Hugging Face card the repo cites (`hugging-face-card`), or, where
  the repo cites no card, the model name the index serves and the record's
  Hugging Face ID (`name-and-hugging-face-id`). The repo records no served
  snapshot date for the card-basis models, so their version is accepted on that
  identity in the reviewed pull request that adds the entry. Otherwise the entry
  is `no_exact_listing`, carries no price, and the report shows `no reference`.
  A nearest match is never used.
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
- The matched entries were checked against OpenRouter's model records on
  2026-12-21. For `llama-3.3-70b`, `gemma-4-26b`, `deepseek-v4.1-flash` and
  `kimi-k3`, the record's Hugging Face ID is the card that
  `docs/configuration.md` cites for the same Gyblos ID
  (`meta-llama/Llama-3.3-70B-Instruct`, `google/gemma-4-26B-A4B-it`,
  `deepseek-ai/DeepSeek-V4.1-Flash`, `moonshotai/Kimi-K3`). Their basis is
  `hugging-face-card`. The records of gemma, DeepSeek and Kimi carry a dated
  canonical slug; Llama's record does not, so its `openRouterId` is undated. The
  repo records no served snapshot date for these models, so for gemma, DeepSeek
  and Kimi the version is accepted on the card identity, not on a dated check.
  The DeepSeek entry was `no_exact_listing` before, because the served version
  was not recorded; it is matched now on that card identity.
- On 2026-12-23 the catalog replaced `deepseek-v4.1-flash` with
  `deepseek-v4.1-flash-1214`, because the undated name and each dated release
  are different models. The DeepSeek entry now names that release: the record's
  Hugging Face ID is `deepseek-ai/DeepSeek-V4.1-Flash-1214`, the repository that
  `docs/configuration.md` cites.
- `docs/configuration.md` cites the `Qwen/Qwen4-35B-A3B` card since the catalog
  added `qwen4-35b-a3b`, so that entry's basis is `hugging-face-card`.
- On 2026-12-21 `glm-5.3` and `qwen4-35b-a3b` were not cited in
  `docs/configuration.md`, so their match rests on the model name the index
  serves (GLM 5.3, Qwen4 35B A3B) and the record's Hugging Face ID
  (`zai-org/GLM-5.3`, `Qwen/Qwen4-35B-A3B`). Their basis was
  `name-and-hugging-face-id`, and `glm-5.3` keeps it. Maintainers confirmed both
  matches on 2026-12-21, so they stay `matched`. The protocol catalog has
  `glm-5.3-flash`, a different model (`zai-org/GLM-5.3-Flash`), and `glm-5.3` is
  not mapped to it.
- A maintainer can reject any match, and the entry then becomes
  `no_exact_listing`.
- The reference file is a snapshot. Each entry carries its date in the file, and
  the printed report does not show it, so the prices go stale as OpenRouter
  changes them.
- Listed prices are current offers, not sales. Paid medians are weighted by
  answers, not by tokens, and they count only paid completed answers from buyers
  and wallets that are not excluded.
- The five-buyer threshold keeps a single buyer's payments from setting a market
  price in the printed report.
