import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { DesktopChannelList } from '../channels-model';
import {
  autoFundingAvailable,
  FUNDING,
  type BuyerFunding,
} from '../funding/model';

export const PICK_NOTICE = {
  LIMIT: 'limit',
  AUTO_UNCHECKED: 'auto-unchecked',
  AUTO_LIMIT: 'auto-limit',
  AUTO_FUNDS: 'auto-funds',
  AUTO_PARTIAL: 'auto-partial',
} as const;
export type PickNoticeKind = (typeof PICK_NOTICE)[keyof typeof PICK_NOTICE];
export const PICK_ACTION = {
  BILLING: 'Open Billing',
  ANOTHER: 'Choose another seller',
  SELLER: 'Choose a seller',
  RETRY: 'Try again',
  FUNDS: 'Add funds',
} as const;
export type PickAction = (typeof PICK_ACTION)[keyof typeof PICK_ACTION];

const { BILLING, ANOTHER, SELLER, RETRY, FUNDS } = PICK_ACTION;
export const PICK_NOTICE_COPY: Record<
  PickNoticeKind,
  { title: string; text: string; actions: readonly PickAction[] }
> = {
  [PICK_NOTICE.LIMIT]: {
    title: "This channel can't cover your limit",
    text: 'Your channel with this seller holds less than "Most per answer". Lower that limit in Billing, or choose another seller.',
    actions: [BILLING, ANOTHER],
  },
  [PICK_NOTICE.AUTO_UNCHECKED]: {
    title: "Couldn't check your channels",
    text: "Auto needs that check before it can choose a seller. Your model didn't change. Try again, or choose a seller yourself.",
    actions: [RETRY, SELLER],
  },
  [PICK_NOTICE.AUTO_LIMIT]: {
    title: "Your channels can't cover your limit",
    text: 'They hold less than "Most per answer", so Auto can\'t use them. Your model didn\'t change. Lower that limit in Billing, or choose a seller yourself.',
    actions: [BILLING, SELLER],
  },
  [PICK_NOTICE.AUTO_FUNDS]: {
    title: 'Add USDC to use Auto',
    text: "Your channels are used up and your wallet can't cover a new deposit. Your model didn't change.",
    actions: [FUNDS],
  },
  [PICK_NOTICE.AUTO_PARTIAL]: {
    title: "Some sellers didn't load",
    text: "The sellers that loaded can't answer with your channels right now. Your model didn't change. Try again.",
    actions: [RETRY],
  },
};

export function belowAnswerLimit(
  funding: BuyerFunding | null,
  maxAtomic: string,
) {
  return (
    !!funding &&
    !funding.poolLimited &&
    !!funding.renewalDepositAtomic &&
    BigInt(funding.renewalDepositAtomic) < BigInt(maxAtomic)
  );
}

function nothingLeft(
  observations: readonly (BuyerFunding | null)[],
  channels: DesktopChannelList | null,
) {
  if (!channels) return false;
  const held = channels.channels
    .filter(
      (row) =>
        !row.refundSettled &&
        (row.state !== BUYER_CHANNEL_STATES.CLOSED ||
          row.returnsAtomic !== null),
    )
    .reduce(
      (sum, row) =>
        sum +
        (row.returnsAtomic === null
          ? BigInt(row.depositAtomic) - BigInt(row.usedAtomic)
          : BigInt(row.returnsAtomic)),
      0n,
    );
  return observations.every(
    (item) =>
      item !== null &&
      item.balanceAtomic !== null &&
      BigInt(item.balanceAtomic) + held <
        BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic),
  );
}

export interface AutoRefusal {
  policy: Parameters<typeof autoFundingAvailable>[0];
  observations: readonly (BuyerFunding | null)[];
  available: Exclude<ReturnType<typeof autoFundingAvailable>, true>;
  partial: boolean;
}

export async function autoPickNotice(
  { policy, observations, available, partial }: AutoRefusal,
  channels: () => Promise<DesktopChannelList | null>,
): Promise<PickNoticeKind | undefined> {
  if (available === SESSION_CODES.STATUS_UNKNOWN)
    return PICK_NOTICE.AUTO_UNCHECKED;
  if (available === null)
    return policy.depositAtomic &&
      observations.some((item) => item?.payer !== policy.payer)
      ? PICK_NOTICE.AUTO_UNCHECKED
      : undefined;
  if (available !== false && available !== FUNDING.channelLimit)
    return undefined;
  if (partial) return PICK_NOTICE.AUTO_PARTIAL;
  if (available === FUNDING.channelLimit)
    return observations.every((item) =>
      belowAnswerLimit(item, policy.maxAtomic),
    )
      ? PICK_NOTICE.AUTO_LIMIT
      : undefined;
  return nothingLeft(observations, await channels().catch(() => null))
    ? PICK_NOTICE.AUTO_FUNDS
    : undefined;
}
