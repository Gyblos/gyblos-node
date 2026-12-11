import { USDC_ATOMIC_UNITS_PER_USDC } from '@gyblos/node/constants';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import type { BuyerFunding } from '../funding/model';
import { USDC_DISPLAY } from './constants';

const ATOMIC_DIGITS = /^\d+$/;

type Balance = Pick<BuyerFunding, 'balanceAtomic'> | null;

function knownAtomic(funding: Balance) {
  const atomic = funding?.balanceAtomic;
  return atomic != null &&
    atomic.length <= PUBLIC_RECORD_LIMITS.maxAtomicDigits &&
    ATOMIC_DIGITS.test(atomic)
    ? atomic
    : null;
}

export function statusBalanceKnown(funding: Balance) {
  return knownAtomic(funding) !== null;
}

function centsDigits(atomic: string) {
  const { CENTS_PER_USDC } = USDC_DISPLAY;
  const cents = BigInt(atomic) / (USDC_ATOMIC_UNITS_PER_USDC / CENTS_PER_USDC);
  return (
    cents / CENTS_PER_USDC +
    '.' +
    String(cents % CENTS_PER_USDC).padStart(2, '0')
  );
}

export function statusBalanceDigits(funding: Balance) {
  const atomic = knownAtomic(funding);
  return atomic === null ? null : centsDigits(atomic);
}

export function statusBalanceLabel(funding: Balance, loading: boolean) {
  const digits = statusBalanceDigits(funding);
  if (digits !== null) {
    const amount = digits + ' USDC';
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
