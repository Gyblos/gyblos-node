import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import {
  BUYER_POOL_REFUSAL,
  type BuyerPoolRefusal,
} from '@gyblos/node/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  channelDepositAtomic,
  depositShortfall,
  renewalShortfall,
  usdcDigits,
  type autoFundingAvailable,
  type BuyerFunding,
} from '../funding/model';

export const PAID_PICK_STEP = {
  CONFIGURE: 'configure',
  READY: 'ready',
  LIMIT: 'limit',
  OPENING: 'opening',
} as const;
export type PaidPickStep = (typeof PAID_PICK_STEP)[keyof typeof PAID_PICK_STEP];

export const PAID_PICK_DEFAULT_MAXIMUM_ATOMIC =
  BATCH_SESSION_DEFAULTS.maxDepositAtomic;

export function paidPickMaximum(maxAtomic: string, depositAtomic: string) {
  const maximum =
    maxAtomic === '0' ? PAID_PICK_DEFAULT_MAXIMUM_ATOMIC : maxAtomic;
  return BigInt(maximum) > BigInt(depositAtomic) ? depositAtomic : maximum;
}

export function paidPickFunded(
  available: ReturnType<typeof autoFundingAvailable>,
): available is true | typeof SESSION_CODES.REPLACEMENT_REQUIRED {
  return available === true || available === SESSION_CODES.REPLACEMENT_REQUIRED;
}

export function paidPickShortfall(
  funding:
    | Pick<
        BuyerFunding,
        'balanceAtomic' | 'channelRemainingAtomic' | 'renewalDepositAtomic'
      >
    | null
    | undefined,
  depositAtomic: string | null | undefined,
) {
  const balance = funding?.balanceAtomic;
  if (balance == null) return null;
  const missing =
    (funding && renewalShortfall(funding)) ??
    depositShortfall(
      balance,
      depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
    );
  return missing !== '0' ? { balance, missing } : null;
}

export function paidPickStep({
  configured,
  maxAtomic,
  poolLimited,
  opening,
  channelRemainingAtomic,
}: {
  configured: boolean;
  maxAtomic: string;
  poolLimited?: boolean;
  opening?: boolean;
  channelRemainingAtomic?: string | null;
}): PaidPickStep {
  if (!configured || maxAtomic === '0') return PAID_PICK_STEP.CONFIGURE;
  const covered =
    channelRemainingAtomic != null &&
    BigInt(channelRemainingAtomic) >= BigInt(maxAtomic);
  if (opening && poolLimited && !covered) return PAID_PICK_STEP.OPENING;
  if (poolLimited && !covered) return PAID_PICK_STEP.LIMIT;
  return PAID_PICK_STEP.READY;
}

export function channelLimitView({
  limitAtomic,
  committedAtomic,
  depositAtomic,
}: {
  limitAtomic: string;
  committedAtomic: string;
  depositAtomic: string;
}) {
  const limit = BigInt(limitAtomic);
  const committed = BigInt(committedAtomic);
  const freeAtomic = limit > committed ? String(limit - committed) : '0';
  return {
    freeAtomic,
    missingAtomic: depositShortfall(freeAtomic, depositAtomic),
    minimumAtomic: String(committed + BigInt(depositAtomic)),
  };
}

export function channelLimitAmountError(value: string, minimumAtomic: string) {
  const atomic = channelDepositAtomic(value);
  if (atomic === null) return 'Enter a valid USDC amount.';
  return atomic < BigInt(minimumAtomic)
    ? 'Enter at least ' + usdcDigits(minimumAtomic) + ' USDC.'
    : '';
}
export const POOL_NOTICE = {
  LIMIT: 'limit',
  SELLER_CHANNEL: 'seller-channel',
  OPENING: 'opening',
  PENDING: 'pending',
  NEUTRAL: 'neutral',
} as const;
export type PoolNoticeKind = (typeof POOL_NOTICE)[keyof typeof POOL_NOTICE];
export interface PoolNotice {
  kind: PoolNoticeKind;
  view: ReturnType<typeof channelLimitView> | null;
}
export function poolNotice({
  refusal,
  opening,
  limitAtomic,
  committedAtomic,
  depositAtomic,
}: {
  refusal: BuyerPoolRefusal | undefined;
  opening: boolean;
  limitAtomic: string | undefined;
  committedAtomic: string | undefined;
  depositAtomic: string;
}): PoolNotice {
  if (refusal === BUYER_POOL_REFUSAL.SELLER_CHANNEL)
    return { kind: POOL_NOTICE.SELLER_CHANNEL, view: null };
  if (refusal === BUYER_POOL_REFUSAL.PENDING)
    return {
      kind: opening ? POOL_NOTICE.OPENING : POOL_NOTICE.PENDING,
      view: null,
    };
  if (refusal === BUYER_POOL_REFUSAL.LIMIT && limitAtomic && committedAtomic) {
    const view = channelLimitView({
      limitAtomic,
      committedAtomic,
      depositAtomic,
    });
    if (view.missingAtomic !== '0') return { kind: POOL_NOTICE.LIMIT, view };
  }
  return { kind: POOL_NOTICE.NEUTRAL, view: null };
}
