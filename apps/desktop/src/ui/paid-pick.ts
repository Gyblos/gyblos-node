import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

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
