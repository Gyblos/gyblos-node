import { USDC_ATOMIC_UNITS_PER_USDC } from '@gyblos/node/constants';

import { USDC_DISPLAY } from '../constants';

export function statusBalanceAmount(atomic: string) {
  const { CENTS_PER_USDC } = USDC_DISPLAY;
  const cent = USDC_ATOMIC_UNITS_PER_USDC / CENTS_PER_USDC;
  const cents = (BigInt(atomic) + cent / 2n) / cent;
  return (
    cents / CENTS_PER_USDC +
    '.' +
    String(cents % CENTS_PER_USDC).padStart(2, '0') +
    ' USDC'
  );
}

export function statusBalanceLabel(
  funding: { balanceAtomic: string | null } | null,
  loading: boolean,
) {
  if (funding?.balanceAtomic != null) {
    const amount = statusBalanceAmount(funding.balanceAtomic);
    return { text: amount, announce: amount + ' available' };
  }
  return loading
    ? { text: 'Checking balance…', announce: 'Checking balance' }
    : { text: 'Balance unavailable', announce: 'Balance unavailable' };
}
