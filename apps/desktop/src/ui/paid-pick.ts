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
  channelOpensWith,
  depositShortfall,
  openingShortfall,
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

export function paidPickWaitsForQuestion(
  funding:
    | Pick<BuyerFunding, 'balanceAtomic' | 'channelRemainingAtomic'>
    | null
    | undefined,
  depositAtomic: string | null | undefined,
) {
  return (
    funding != null &&
    funding.balanceAtomic !== null &&
    funding.channelRemainingAtomic === null &&
    !channelOpensWith(
      funding.balanceAtomic,
      depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
    )
  );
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
    openingShortfall(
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
  covered,
}: {
  configured: boolean;
  maxAtomic: string;
  poolLimited?: boolean;
  opening?: boolean;
  covered?: boolean;
}): PaidPickStep {
  if (!configured || maxAtomic === '0') return PAID_PICK_STEP.CONFIGURE;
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
}): PoolNoticeKind {
  if (refusal === BUYER_POOL_REFUSAL.SELLER_CHANNEL)
    return POOL_NOTICE.SELLER_CHANNEL;
  if (refusal === BUYER_POOL_REFUSAL.PENDING)
    return opening ? POOL_NOTICE.OPENING : POOL_NOTICE.PENDING;
  if (
    refusal === BUYER_POOL_REFUSAL.LIMIT &&
    limitAtomic &&
    committedAtomic &&
    channelLimitView({ limitAtomic, committedAtomic, depositAtomic })
      .missingAtomic !== '0'
  )
    return POOL_NOTICE.LIMIT;
  return POOL_NOTICE.NEUTRAL;
}
