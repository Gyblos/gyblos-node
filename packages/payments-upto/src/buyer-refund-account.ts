import { address, type createSolanaRpc, type KeyPairSigner } from '@solana/kit';
import {
  payerTokenAccountInstruction,
  UPTO_COMMITMENT,
  uptoSend,
  uptoTokenAccount,
} from 'x402-upto-metered';

import { TIMEOUTS } from '@gyblos/config';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import {
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import type { BatchStoredSession } from './batch-session-state';
import { waitBatch } from './batch-session-wait';

type Rpc = ReturnType<typeof createSolanaRpc>;

export async function refundAccountMissing(
  rpc: Rpc,
  terms: PaymentSessionTerms,
  stored: BatchStoredSession | undefined,
) {
  if (
    !stored ||
    stored.empty ||
    stored.notCreated ||
    stored.snapshot.state === SESSION_STATES.CLOSED
  )
    return false;
  const account = await uptoTokenAccount(
    terms.buyer,
    terms.mint,
    TOKEN_PROGRAM_ADDRESS,
  );
  const { value } = await rpc
    .getAccountInfo(address(account), {
      commitment: UPTO_COMMITMENT,
      encoding: 'base64',
    })
    .send({ abortSignal: AbortSignal.timeout(TIMEOUTS.rpc) });
  return value === null;
}

export async function restoreRefundAccount(
  rpc: Rpc,
  payer: KeyPairSigner,
  terms: PaymentSessionTerms,
) {
  const create = await payerTokenAccountInstruction(
    payer,
    terms.mint,
    TOKEN_PROGRAM_ADDRESS,
  );
  await waitBatch(uptoSend(rpc, payer, [create]), TIMEOUTS.rpc);
}
