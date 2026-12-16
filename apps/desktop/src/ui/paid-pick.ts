import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  depositShortfall,
  type autoFundingAvailable,
  type BuyerFunding,
} from '../funding/model';

export const PAID_PICK_STEP = {
  CONFIGURE: 'configure',
  READY: 'ready',
  LIMIT: 'limit',
} as const;
export type PaidPickStep = (typeof PAID_PICK_STEP)[keyof typeof PAID_PICK_STEP];

export const PAID_PICK_DEFAULT_MAXIMUM_ATOMIC =
  BATCH_SESSION_DEFAULTS.maxDepositAtomic;

export function paidPickMaximum(maxAtomic: string, depositAtomic: string) {
  const maximum =
    maxAtomic === '0' ? PAID_PICK_DEFAULT_MAXIMUM_ATOMIC : maxAtomic;
  return BigInt(maximum) > BigInt(depositAtomic) ? depositAtomic : maximum;
}

export function paidPickReady(
  available: ReturnType<typeof autoFundingAvailable>,
  chatNotice: string | undefined,
) {
  return paidPickFunded(available) && chatNotice === undefined;
}

export function paidPickFunded(
  available: ReturnType<typeof autoFundingAvailable>,
): available is true | typeof SESSION_CODES.REPLACEMENT_REQUIRED {
  return available === true || available === SESSION_CODES.REPLACEMENT_REQUIRED;
}

export function paidPickShortfall(
  funding:
    | Pick<BuyerFunding, 'balanceAtomic' | 'renewalDepositAtomic'>
    | null
    | undefined,
  depositAtomic: string | null | undefined,
) {
  const balance = funding?.balanceAtomic;
  if (balance == null) return null;
  const deposit =
    funding?.renewalDepositAtomic ??
    depositAtomic ??
    BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  const missing = depositShortfall(balance, deposit);
  return missing !== '0' ? { balance, missing } : null;
}

export function paidPickStep({
  configured,
  maxAtomic,
  poolLimited,
  channelRemainingAtomic,
}: {
  configured: boolean;
  maxAtomic: string;
  poolLimited?: boolean;
  channelRemainingAtomic?: string | null;
}): PaidPickStep {
  if (!configured || maxAtomic === '0') return PAID_PICK_STEP.CONFIGURE;
  const covered =
    channelRemainingAtomic != null &&
    BigInt(channelRemainingAtomic) >= BigInt(maxAtomic);
  if (poolLimited && !covered) return PAID_PICK_STEP.LIMIT;
  return PAID_PICK_STEP.READY;
}
