import { USDC_ATOMIC_UNITS_PER_USDC } from '@gyblos/node/constants';

import type { BuyerFunding } from '../funding/model';
import { USDC_DISPLAY } from './constants';

const ATOMIC_DIGITS = /^\d+$/;

export function statusBalanceAmount(atomic: string) {
  const { CENTS_PER_USDC } = USDC_DISPLAY;
  const cents = BigInt(atomic) / (USDC_ATOMIC_UNITS_PER_USDC / CENTS_PER_USDC);
  return (
    cents / CENTS_PER_USDC +
    '.' +
    String(cents % CENTS_PER_USDC).padStart(2, '0') +
    ' USDC'
  );
}

export function statusBalanceLabel(
  funding: Pick<BuyerFunding, 'balanceAtomic'> | null,
  loading: boolean,
) {
  const atomic = funding?.balanceAtomic;
  if (atomic != null && ATOMIC_DIGITS.test(atomic)) {
    const amount = statusBalanceAmount(atomic);
    return { text: amount, announce: amount + ' available' };
  }
  return loading
    ? { text: 'Checking balance…', announce: 'Checking balance' }
    : { text: 'Balance unavailable', announce: 'Balance unavailable' };
}

export function statusRefreshMessage(status: boolean, balance: boolean) {
  if (!status) return 'Status could not be refreshed. Try again.';
  return balance
    ? 'Balances and status updated'
    : 'Balance unavailable. Try again.';
}
