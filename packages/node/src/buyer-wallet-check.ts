import { controlAtomic } from '@gyblos/protocol/control-validation';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { bounded } from './buyer-operation';
import { InsufficientWalletBalanceError } from './buyer-paid-error';
import type { BuyerSessionBackend } from './session-backend';

export async function checkWalletBalance(
  backend: Pick<BuyerSessionBackend, 'availableBalance'>,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
  refundable = 0n,
) {
  if (!backend.availableBalance) return;
  let balance: string | null = null;
  try {
    const read = await bounded(backend.availableBalance(terms, signal), signal);
    if (read !== null) controlAtomic(read);
    balance = read;
  } catch {
    balance = null;
  }
  if (balance === null) return;
  if (BigInt(balance) + refundable < BigInt(terms.depositAtomic))
    throw new InsufficientWalletBalanceError({
      required_atomic: terms.depositAtomic,
      balance_atomic: balance,
      network: terms.network,
      mint: terms.mint,
      deposit_address: terms.buyer,
    });
}
