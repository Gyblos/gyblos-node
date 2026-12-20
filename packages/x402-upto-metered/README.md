# x402-upto-metered

Reads and withdrawal for x402 payment channels on Solana:

- what finalized history and token balances say about a channel;
- the token accounts a settlement pays into, created before they are needed;
- the payer's way out of a stuck channel: request close, wait for the grace,
  then seal and distribute.

It doesn't assume HTTP or any transport, and it opens or settles no channel: the
x402 SDK's own scheme does that.

Status: pre-release and private (`"private": true`). The published name is
provisional.

## Requirements

- Runtime dependencies: `@x402/svm` and `@solana/kit`, at the versions pinned in
  `package.json`.

## API

Every export is in `src/index.ts`.

| Export                                                      | What it does                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createUptoChannelHistory`                                  | What finalized history says about a channel address: the finalized tip, its successful transactions oldest first (optionally bounded at a checkpoint proven by an earlier complete scan), the newest signature seen, the oldest slot the RPC serves, and whether the account exists. For reconciliation. |
| `createUptoReceiptReader`                                   | Reports escrow funding or a final settlement. Required reads need an explicit status and both token balance arrays for successful channel transactions. Empty arrays are valid. `expectedSuccess` requires a successful receipt with the channel in the static or loaded keys.                           |
| `hasUptoTokenAttribution`                                   | Validates canonical Solana owner and mint addresses without trimming.                                                                                                                                                                                                                                    |
| `hasUptoTransactionStatus`                                  | Checks an explicit success or supported Solana failure, agreement with legacy status if present, and an optional expected result.                                                                                                                                                                        |
| `hasUptoTokenAmount`                                        | Checks the raw balance amount is a canonical unsigned 64-bit decimal.                                                                                                                                                                                                                                    |
| `createUptoRecipientAccounts`, `uptoRecipientTokenAccounts` | Make the token accounts a settlement pays into exist before the seller charges (payTo, fee treasury, payee and the payer's refund account), at the fee payer's cost. A missing account would send its share to the program treasury for good.                                                            |
| `createUptoWithdrawal`                                      | The payer's way out of a stuck channel; see [Withdrawal](#withdrawal).                                                                                                                                                                                                                                   |
| `parseUptoWithdrawalAttempt`                                | Validates saved withdrawal metadata before recovery.                                                                                                                                                                                                                                                     |

### Program instructions

`requestCloseInstruction`, `sealInstruction`, `distributeInstruction`,
`tokenAccountInstruction`, `payerTokenAccountInstruction`,
`uptoDistributionHash`, `uptoTokenAccount` and `uptoProgramTreasury` encode the
payment-channels program instructions and addresses as the SDK's generated
client does; the SDK doesn't export these builders. A test compares every byte
with the SDK.

### Constants and errors

`UPTO_WITHDRAW_STEPS`, `UPTO_PROGRAM` and the other `UPTO_*` constants, plus
`UptoError` and `uptoError`.

## Withdrawal

`createUptoWithdrawal` takes the payer one step at a time from confirmed native
channel state:

1. Select the step: request close, wait for the grace, then seal and distribute.
2. Sign the transaction and derive its signature from the signed bytes.
3. Save the signature and original blockhash lifetime through the optional
   recovery context's durable `save` callback. A failed save stops the send.
4. Broadcast. A lost or mismatched RPC reply returns the signature unconfirmed,
   without resending. A definitive preflight or chain rejection throws
   `UPTO_CHAIN_REJECTED`.
5. Observe. Recovery with the last `UptoWithdrawalAttempt` reads the historical
   signature status and finalized, context-bound channel state. It never sends a
   replacement in the same call that resolves a pending attempt.

Guarantees and duties:

- Confirmation describes transaction status, not a verified refund amount; use
  finalized receipt and history checks for that.
- Nonfinal or unavailable observations stay uncertain.
- Hosts keep resolved metadata to avoid stale bank views, and serialize their
  compare-and-set writes.
- Durable mode needs a partial signer; modifying or sending-only wallets are
  refused.
- The same sender creates recipient accounts, where an unconfirmed send still
  refuses admission.

## Rules

- No dependency on any Gyblos package.
- Every failure is an `UptoError` whose message is a static code from
  `UPTO_ERROR_CODES` (for example `UPTO_CHAIN_REJECTED`, `UPTO_UNAVAILABLE`,
  `UPTO_JOURNAL_UNAVAILABLE`). RPC URLs, keys and upstream text never appear in
  it.

## Development

From the monorepo root:

```sh
pnpm --filter x402-upto-metered test
```

## License

Apache-2.0. See `LICENSE` and `NOTICE`.
