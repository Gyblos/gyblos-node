import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import type { X402Result } from '@gyblos/desktop/x402-model';

export const PREVIEW_MONEY_TURN = {
  UNCONFIRMED: 'channel-unconfirmed',
  REPEATED: 'question-repeated',
  NOT_PREPARED: 'payment-not-prepared',
  MODEL_DOWN: 'seller-model-down',
  NO_ANSWER: 'no-answer',
} as const;
export type PreviewMoneyTurn =
  (typeof PREVIEW_MONEY_TURN)[keyof typeof PREVIEW_MONEY_TURN];

export const PREVIEW_MONEY_ACTION = {
  CHANNELS: 'channels',
  SELLERS: 'sellers',
  EDIT: 'edit',
} as const;
export type PreviewMoneyAction =
  (typeof PREVIEW_MONEY_ACTION)[keyof typeof PREVIEW_MONEY_ACTION];

export const PREVIEW_SPENT = {
  QUERY: 'spent',
  REVIEW: 'review',
  UNREADABLE: 'unreadable',
} as const;
export type PreviewSpent = Exclude<
  (typeof PREVIEW_SPENT)[keyof typeof PREVIEW_SPENT],
  typeof PREVIEW_SPENT.QUERY
>;

export const PREVIEW_CHANNEL_CHECK = {
  QUERY: 'channel-check',
  FAILED: 'failed',
} as const;

export const PREVIEW_MONEY_COPY = {
  noBalance: 'No USDC in your wallet',
  spent: {
    [PREVIEW_SPENT.REVIEW]: "Can't be shown while a payment is being checked",
    [PREVIEW_SPENT.UNREADABLE]: 'Spending could not be read',
  } satisfies Record<PreviewSpent, string>,
  channelCheck:
    "We couldn't check your channel with this seller. Try again in a minute, or choose another seller.",
  channelCheckLabel: 'Could not check',
  channelCheckDetail:
    "We couldn't check your channel with this seller. Try again in a minute.",
} as const;

export const PREVIEW_MONEY_TURNS: Record<
  PreviewMoneyTurn,
  { text: string; actions: readonly PreviewMoneyAction[] }
> = {
  [PREVIEW_MONEY_TURN.UNCONFIRMED]: {
    text: "We couldn't confirm your channel with this seller. This attempt was not sent or charged. Your deposit may already be in the channel.",
    actions: [PREVIEW_MONEY_ACTION.CHANNELS, PREVIEW_MONEY_ACTION.SELLERS],
  },
  [PREVIEW_MONEY_TURN.REPEATED]: {
    text: "You sent this question before and its answer never arrived. We don't know if that one was charged. This attempt was not sent.",
    actions: [PREVIEW_MONEY_ACTION.CHANNELS],
  },
  [PREVIEW_MONEY_TURN.NOT_PREPARED]: {
    text: 'The payment could not be prepared. Your question was not sent or charged. Your deposit may already be in a channel.',
    actions: [PREVIEW_MONEY_ACTION.CHANNELS, PREVIEW_MONEY_ACTION.EDIT],
  },
  [PREVIEW_MONEY_TURN.MODEL_DOWN]: {
    text: "The seller's model did not answer. You were not charged for this question.",
    actions: [PREVIEW_MONEY_ACTION.SELLERS, PREVIEW_MONEY_ACTION.EDIT],
  },
  [PREVIEW_MONEY_TURN.NO_ANSWER]: {
    text: "No answer arrived. We don't know yet if it was charged. Check your channels before sending it again.",
    actions: [PREVIEW_MONEY_ACTION.CHANNELS],
  },
};

export function previewMoneyTurn(query: URLSearchParams) {
  const review = query.get('review');
  return Object.values(PREVIEW_MONEY_TURN).find((value) => value === review);
}

export function previewSpentState(
  query: URLSearchParams,
): PreviewSpent | undefined {
  const spent = query.get(PREVIEW_SPENT.QUERY);
  if (spent === PREVIEW_SPENT.REVIEW || spent === PREVIEW_SPENT.UNREADABLE)
    return spent;
  return undefined;
}

export function previewChannelCheck(query: URLSearchParams) {
  return query.get(PREVIEW_CHANNEL_CHECK.QUERY) === PREVIEW_CHANNEL_CHECK.FAILED
    ? PREVIEW_MONEY_COPY.channelCheck
    : undefined;
}

export const PREVIEW_MONEY_FAILURES: readonly [
  PreviewMoneyTurn,
  X402Result['failureReason'],
][] = [
  [PREVIEW_MONEY_TURN.UNCONFIRMED, NEVER_SENT_REASON.PAYMENT_REVIEW],
  [PREVIEW_MONEY_TURN.REPEATED, NEVER_SENT_REASON.PAYMENT_REVIEW],
  [PREVIEW_MONEY_TURN.NOT_PREPARED, NEVER_SENT_REASON.SELLER_UNAVAILABLE],
  [PREVIEW_MONEY_TURN.MODEL_DOWN, NEVER_SENT_REASON.SELLER_UNAVAILABLE],
  [PREVIEW_MONEY_TURN.NO_ANSWER, undefined],
];
