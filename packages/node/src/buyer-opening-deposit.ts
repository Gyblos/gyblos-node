import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { newSessionTerms, openingDepositAtomic } from './session-policy';

type Policy = Parameters<typeof newSessionTerms>[1];

async function spendableOf(
  pool: BatchBuyerPool,
  terms: PaymentSessionTerms,
  signal: AbortSignal,
) {
  try {
    return (await pool.spendableBalance?.(terms, signal)) ?? null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export async function openingTerms(
  reserved: Map<string, bigint>,
  pool: BatchBuyerPool,
  options: { policy: Policy; now: () => number },
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const full = newSessionTerms(quote, options.policy, options.now());
  const spendable = await spendableOf(pool, full, signal);
  if (spendable === null) return full;
  let held = 0n;
  for (const [id, atomic] of reserved)
    if (id !== quote.offer.nodeId) held += atomic;
  const deposit = openingDepositAtomic(
    options.policy.depositAtomic,
    String(BigInt(spendable) - held),
    quote.offer.maxAtomic,
  );
  if (deposit === null) return full;
  reserved.set(quote.offer.nodeId, BigInt(deposit));
  return newSessionTerms(
    quote,
    { ...options.policy, depositAtomic: deposit },
    options.now(),
  );
}
