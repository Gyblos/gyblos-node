# Promo codes

Operator runbook for issuing and running seller-issued promo codes: the pilot on
2026-12-09 hands out a small batch so people can try Gyblos inference free or at
a discount. The wire contract lives in `packages/protocol/SPEC.md`; the buyer
and seller behavior is described in [Running a node](running-a-node.md).

## What a code is

- A bearer token, `gyblos-promo-v1.<base64 payload>.<base64 signature>`, signed
  with the **seller owner** key over the domain `gyblos/promo-code/v1` and
  carrying `{version, owner, nonce, expiresAt, discountBps}`. `discountBps` runs
  from 1 to 10,000; 10,000 is 100% free, and a partial discount never takes a
  positive price below 1 atomic unit.
- Validated **locally** by every seller of that owner. There is no registry and
  no endpoint: a code works with one seller or with several sellers that share
  the owner, and it never works with another owner's sellers.
- Bound into the signed quote, so a discounted paid offer is charged at the
  discounted rate by the payment session.
- Single-use **per buyer node**, not per code: the first buyer node that redeems
  a nonce keeps it until the code expires.
- Not secret from its holder: anyone who receives a code before it is redeemed
  can burn it.

## Before you mint

- A seller home with an owner key (`gyblos seller init`) on the network you will
  run for the pilot.
- The offer the codes should unlock: `[free] promo_required = true` for a
  promo-only free offer, or a priced offer you want to discount.
- The seller home those codes belong to: an explicit `GYBLOS_HOME`, or the
  default home when the seller runs there.

## Mint a batch

```sh
export GYBLOS_HOME=~/.gyblos/pilot-seller
codes=$(mktemp ~/pilot-codes.XXXXXX)
gyblos seller promo mint 10 10000 30 > "$codes"
```

`mktemp` creates the file with mode `600` before the redirect, so the codes are
private from their first byte whatever the shell's `umask` is, and a batch
already saved is never deleted or overwritten (a `mktemp` name is unique; with
`set -C` the shell still refuses to clobber an existing file).

Arguments, in order: `count` (1 to 1000), `discountBps` (1 to 10000) and `days`
(1 to 3650). The command prints one token per line on stdout and a one-line
summary on stderr (count, discount and expiry); a wrong argument count or an
invalid value prints usage on stderr and exits non-zero. `mint` works on any
seller home, including the default one.

`gyblos seller promo list` shows every batch the home issued with its discount,
creation time, expiry and how many of its codes a buyer already redeemed;
`--json` writes one result document whose `data` is the same rows. Tokens are
not stored anywhere, so a batch that was not saved can only be replaced by
minting a new one; the home keeps `promo-batches.json` (mode `600`, nonces and
terms only, at most 100 batches or 256 KiB), which is what `list` reads. When
that file is full, `mint` stops with `PROMO_BATCHES_LIMIT_REACHED` and writes
nothing.

Record next to the batch file, not inside it: the owner address, the count, the
exchange rate, the expiry date and which code went to whom.

## Distribute

- One code per person, over a private channel. Never paste codes into a public
  issue, a commit, a chat room or a screenshot.
- The batch file is a private secret: keep it at `600`, out of the repository
  and out of any backup that syncs publicly.
- Codes expire at the moment minted plus `days`; they cannot be extended. Mint a
  new batch instead.

## Verify before the pilot

1. Start the seller with the pilot offer.
2. On the buyer side, open the desktop app's **Settings → Promo code**, paste
   one code and choose **Apply code**. The section shows `Free` (or `-N%`) and
   the expiry day. From a checkout the equivalent is `gyblos buyer code <code>`.
3. Ask for a quote: only that owner's sellers apply the discount, and a
   `promo_required` offer refuses a request without a code.
4. Check the seller home's `promo-redemptions.json`: the redeemed nonce is bound
   to the buyer node that used it.
5. Restart the app once: the code survives, and a saved code reaches the buyer
   the next time it starts.

## Operate during the pilot

- To extend, mint another batch; codes already handed out are unaffected.
- A corrupt or unreadable `promo-redemptions.json` fails closed:
  `PROMO_REDEMPTIONS_UNAVAILABLE` and no new redemption. Restore the last backup
  instead of deleting the file, or a buyer can reuse a code.
- If the seller directory's mode refuses a private write, or another `mint`
  holds `promo-batches.lock`, the command exits 1 with
  `PRIVATE_FILE_UNAVAILABLE` and stores nothing; check the home's mode, or run
  it again once the other command ends.
- A corrupt or unreadable `promo-batches.json` fails closed:
  `PROMO_BATCHES_UNAVAILABLE` and no new batch. `gyblos seller promo list` is
  read-only, so it never rewrites the file. At 100 batches or 256 KiB, `mint`
  refuses with `PROMO_BATCHES_LIMIT_REACHED`; `list` still works.
- A failed persist poisons the ledger until the seller restarts, again failing
  closed. Fix the disk or permission problem first.
- The ledger is capped at 256 KiB of compact JSON. Watch its growth across
  batches; when it is full, new redemptions stop.
- The offer's own free limits still apply (`daily_token_cap`, `per_buyer_cap`).
  A code does not raise them.

## Limits to know

- A leaked unused code can be burned by anyone before it expires, and no command
  withdraws a code once it is out: keep batches small and expiries short.
- No per-code usage cap: the first buyer keeps its code until expiry, bounded
  only by the offer's free limits.
- Codes are owner-scoped: a code never works with sellers of another owner, and
  the buyer sends it only to the owner that signed it.

## Pilot checklist

- [ ] Mint ten codes at `10000` bps with an expiry after the pilot window.
- [ ] Record owner address, batch, expiry and code number → person.
- [ ] Confirm the seller offer has `promo_required = true`.
- [ ] Smoke-test one code in the desktop app: quote free, redemption recorded.
- [ ] Keep the batch file private (`600`), outside the repository.
- [ ] Plan the next batch before the first one expires.
