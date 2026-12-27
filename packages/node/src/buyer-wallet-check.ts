import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type {
  BatchPoolOptions,
  UnconfirmedDeposit,
} from '@gyblos/payments-upto/batch-session';
import { controlAtomic } from '@gyblos/protocol/control-validation';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { InsufficientWalletBalanceError } from './buyer-paid-error';
import { bounded } from './operation';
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

export function poolWalletFunding(
  read: (
    terms: PaymentSessionTerms,
    signal: AbortSignal,
    unconfirmed: readonly UnconfirmedDeposit[],
  ) => Promise<string | null>,
): NonNullable<BatchPoolOptions['fund']> {
  return async (terms, unsignedAtomic, unconfirmed) => {
    const signal = AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs);
    let balance: string | null = null;
    try {
      const value = await bounded(read(terms, signal, unconfirmed), signal);
      balance = value === null ? null : controlAtomic(value);
    } catch {
      balance = null;
    }
    if (balance === null) return sessionFail(SESSION_CODES.UNAVAILABLE);
    const free = BigInt(balance) - BigInt(unsignedAtomic);
    if (free < BigInt(terms.depositAtomic))
      throw new InsufficientWalletBalanceError({
        required_atomic: terms.depositAtomic,
        balance_atomic: String(free > 0n ? free : 0n),
        network: terms.network,
        mint: terms.mint,
        deposit_address: terms.buyer,
      });
  };
}

export async function walletRefusal<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof PaymentSessionError &&
      error.cause instanceof InsufficientWalletBalanceError
    )
      throw error.cause;
    throw error;
  }
}
