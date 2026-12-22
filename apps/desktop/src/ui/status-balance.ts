import { USDC_ATOMIC_UNITS_PER_USDC } from '@gyblos/node/constants';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import type { BuyerFunding } from '../funding/model';
import { MONEY_COPY } from '../money-copy';
import { BALANCE_RETRY, USDC_DISPLAY } from './constants';

const ATOMIC_DIGITS = /^\d+$/;

type Balance = Pick<BuyerFunding, 'balanceAtomic' | 'lastBalanceAtomic'> | null;

function validAtomic(atomic: string | null | undefined) {
  return atomic != null &&
    atomic.length <= PUBLIC_RECORD_LIMITS.maxAtomicDigits &&
    ATOMIC_DIGITS.test(atomic)
    ? atomic
    : null;
}

function knownAtomic(funding: Balance) {
  return validAtomic(funding?.balanceAtomic);
}

function lastKnownAtomic(funding: Balance) {
  return validAtomic(funding?.lastBalanceAtomic);
}

export function balanceRetryDelay(
  funding: Pick<BuyerFunding, 'balanceAtomic'> | null,
  retries: number,
  payer: string | undefined,
) {
  if (funding ? funding.balanceAtomic !== null : !payer) return null;
  return BALANCE_RETRY.delaysMs[retries] ?? BALANCE_RETRY.steadyMs;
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

export function availableDetail(funding: Balance, loading: boolean) {
  if (loading) return 'Checking balance…';
  const atomic = knownAtomic(funding);
  if (atomic === null) return 'Balance unavailable';
  return BigInt(atomic) > 0n ? 'Ready to use' : MONEY_COPY.noBalance;
}

export function statusBalanceLabel(funding: Balance, loading: boolean) {
  const digits = statusBalanceDigits(funding);
  if (digits !== null) {
    const amount = digits + ' USDC';
    return { text: amount, announce: amount + ' available' };
  }
  const last = lastKnownAtomic(funding);
  if (last !== null) {
    const amount = centsDigits(last) + ' USDC';
    return {
      text: amount + ' · last checked',
      announce: amount + ', last checked',
    };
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
