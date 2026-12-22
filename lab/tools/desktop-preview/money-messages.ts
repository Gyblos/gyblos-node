import { MONEY_COPY } from '@gyblos/desktop/money-copy';
import {
  MONEY_TURN_ACTION,
  type MoneyTurnView,
} from '@gyblos/desktop/money-turn';
import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import type { X402Result } from '@gyblos/desktop/x402-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

export const PREVIEW_MONEY_TURN = {
  UNCONFIRMED: 'channel-unconfirmed',
  REPEATED: 'question-repeated',
  NOT_PREPARED: 'payment-not-prepared',
  MODEL_DOWN: 'seller-model-down',
  NO_ANSWER: 'no-answer',
} as const;
export type PreviewMoneyTurn =
  (typeof PREVIEW_MONEY_TURN)[keyof typeof PREVIEW_MONEY_TURN];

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
  noBalance: MONEY_COPY.noBalance,
  spent: {
    [PREVIEW_SPENT.REVIEW]: MONEY_COPY.spentReview,
    [PREVIEW_SPENT.UNREADABLE]: MONEY_COPY.spentUnreadable,
  } satisfies Record<PreviewSpent, string>,
  channelCheck: MONEY_COPY.channelCheck,
  channelCheckLabel: MONEY_COPY.channelCheckLabel,
  channelCheckDetail: MONEY_COPY.channelCheckDetail,
} as const;

const { CHANNELS, SELLERS, EDIT } = MONEY_TURN_ACTION;
export const PREVIEW_MONEY_TURNS: Record<PreviewMoneyTurn, MoneyTurnView> = {
  [PREVIEW_MONEY_TURN.UNCONFIRMED]: {
    text: MONEY_COPY.unconfirmed,
    actions: [CHANNELS, SELLERS],
  },
  [PREVIEW_MONEY_TURN.REPEATED]: {
    text: "You sent this question before and its answer never arrived. We don't know if that one was charged. This attempt was not sent.",
    actions: [CHANNELS],
  },
  [PREVIEW_MONEY_TURN.NOT_PREPARED]: {
    text: MONEY_COPY.notPrepared,
    actions: [CHANNELS, EDIT],
  },
  [PREVIEW_MONEY_TURN.MODEL_DOWN]: {
    text: "The seller's model did not answer. You were not charged for this question.",
    actions: [SELLERS, EDIT],
  },
  [PREVIEW_MONEY_TURN.NO_ANSWER]: {
    text: MONEY_COPY.noAnswer,
    actions: [CHANNELS],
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
  [PREVIEW_MONEY_TURN.UNCONFIRMED, SESSION_CODES.STATUS_UNKNOWN],
  [PREVIEW_MONEY_TURN.REPEATED, SESSION_CODES.STATUS_UNKNOWN],
  [PREVIEW_MONEY_TURN.NOT_PREPARED, NEVER_SENT_REASON.NOT_PREPARED],
  [PREVIEW_MONEY_TURN.MODEL_DOWN, undefined],
  [PREVIEW_MONEY_TURN.NO_ANSWER, undefined],
];
