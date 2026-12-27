import {
  BUYER_SESSION_DEFAULT_POLICY,
  NO_SPENDING_CAP_ATOMIC,
} from '@gyblos/config/batch-session';
import { channelBlockerMessage } from '@gyblos/node/buyer-channel-message';
import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { ChannelSettings } from '../channel-settings';
import { CHAT_FAILURE, type ChatFailureReason } from '../constants';
import {
  channelDepositAtomic,
  fundingAmount,
  usdcDigits,
  type BuyerFunding,
} from '../funding/model';
import type { ChatModel } from './model-types';

export const WHEN_EXHAUSTED_OPTIONS = [
  {
    value: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    title: 'Continue with the same seller',
    description:
      'When a channel runs out, a new one opens with the same seller, as long as open deposits stay within the continue limit.',
  },
  {
    value: CHANNEL_WHEN_EXHAUSTED.ASK,
    title: 'Ask me',
    description:
      'Replacing a channel that ran out or ended asks first. A new seller still opens on its own.',
  },
  {
    value: CHANNEL_WHEN_EXHAUSTED.STOP,
    title: 'Stop: only use my open channels',
    description:
      'No new channels open. Requests use the channels open now and stop when they run out.',
  },
] as const satisfies readonly {
  value: ChannelWhenExhausted;
  title: string;
  description: string;
}[];

type ResendModel = Pick<ChatModel, 'id' | 'offerId' | 'automatic'>;
export function replacementResendable(turn: {
  latest: boolean;
  question: string | undefined;
  draft: string;
  turnModel: ResendModel;
  composerModel: ResendModel;
}) {
  const { turnModel, composerModel } = turn;
  return (
    turn.latest &&
    !!turn.question &&
    turn.draft === turn.question &&
    turnModel.id === composerModel.id &&
    turnModel.offerId === composerModel.offerId &&
    turnModel.automatic === composerModel.automatic
  );
}
export function replacementRequest(
  confirmed: boolean,
  model: Pick<ChatModel, 'offerId' | 'automatic'>,
): { replacementConfirmed?: true } {
  return confirmed && (model.offerId || model.automatic)
    ? { replacementConfirmed: true }
    : {};
}
export function limitTurnFunding(
  model: Pick<ChatModel, 'offerId'>,
  policy: { payer: string } | null | undefined,
) {
  return [policy?.payer, model.offerId, !!policy] as const;
}
export function replacementWalletShort(
  funding: BuyerFunding | null,
  depositAtomic: string,
) {
  if (funding?.balanceAtomic == null) return false;
  const refundable = BigInt(funding.channelRemainingAtomic ?? '0');
  return BigInt(funding.balanceAtomic) + refundable < BigInt(depositAtomic);
}
export function continueLimitAtomic(value: string) {
  return value === ''
    ? BigInt(NO_SPENDING_CAP_ATOMIC)
    : channelDepositAtomic(value);
}
export function continueLimitError(value: string, depositAtomic: string) {
  const atomic = continueLimitAtomic(value);
  if (atomic === null) return 'Enter a valid USDC amount.';
  return atomic < BigInt(depositAtomic)
    ? 'Enter at least ' + fundingAmount(depositAtomic) + '.'
    : '';
}
export function continueLimitToSelect(
  settings: ChannelSettings | undefined,
  depositAtomic: string,
): string {
  if (settings?.continueBudgetAtomic) return settings.continueBudgetAtomic;
  const saved = settings?.savedContinueBudgetAtomic;
  if (!saved) return BUYER_SESSION_DEFAULT_POLICY.renewalBudgetAtomic;
  return BigInt(saved) < BigInt(depositAtomic) ? depositAtomic : saved;
}
export function continueLimitShown(budgetAtomic: string | null | undefined) {
  return budgetAtomic && budgetAtomic !== NO_SPENDING_CAP_ATOMIC
    ? budgetAtomic
    : undefined;
}
export function whenExhaustedSummary(settings: ChannelSettings | undefined) {
  const title = WHEN_EXHAUSTED_OPTIONS.find(
    (option) => option.value === settings?.whenExhausted,
  )?.title;
  if (!settings || !title) return undefined;
  const limitAtomic = continueLimitShown(settings.continueBudgetAtomic);
  return limitAtomic
    ? title +
        ', ' +
        usdcDigits(limitAtomic) +
        ' USDC limit, managed in Settings'
    : title + ', managed in Settings';
}

export const CHANNEL_NOT_YET = {
  title: "A new channel can't open yet",
  message: 'Check again in a moment, or review your channels in Billing.',
} as const;
export const EXHAUSTED_COPY = {
  continued: (seller: string, depositAtomic: string) =>
    'Continued with a new ' +
    usdcDigits(depositAtomic) +
    ' USDC channel with ' +
    seller +
    '.',
  continueLimit: (limitAtomic: string, seller: string) =>
    'Continue limit reached: your open channels already hold ' +
    usdcDigits(limitAtomic) +
    ' USDC, so no new channel opens with ' +
    seller +
    '.',
  askReplacement: (seller: string, depositAtomic: string) =>
    'Ask me is on. A new channel with ' +
    seller +
    ' for ' +
    fundingAmount(depositAtomic) +
    ' is needed to continue.',
  openChannel: (seller: string, depositAtomic: string) =>
    'Open a channel with ' +
    seller +
    ' for ' +
    fundingAmount(depositAtomic) +
    '?',
  stopChannel:
    'Stop is on: no new channels open. Requests use only your open channels and stop when they run out.',
  sameSeller: 'the same seller',
} as const;

export function continueLimitDraft(budgetAtomic: string) {
  const limitAtomic = continueLimitShown(budgetAtomic);
  return limitAtomic ? atomicToUsdc(BigInt(limitAtomic)) : '';
}
export function limitTurnView(limitAtomic: string | undefined, seller: string) {
  if (limitAtomic === NO_SPENDING_CAP_ATOMIC)
    return {
      text: CHANNEL_NOT_YET.title + '. ' + CHANNEL_NOT_YET.message,
      limited: false,
    };
  return {
    text: limitAtomic
      ? EXHAUSTED_COPY.continueLimit(limitAtomic, seller)
      : channelBlockerMessage(SESSION_CODES.LIMIT),
    limited: true,
  };
}

export const EXHAUSTED_VIEW = {
  ASK: 'ask',
  STOP: 'stop',
  LIMIT: 'limit',
} as const;
export type ExhaustedView =
  (typeof EXHAUSTED_VIEW)[keyof typeof EXHAUSTED_VIEW];

export function exhaustedView(
  reason: ChatFailureReason | undefined,
  settings: ChannelSettings | undefined,
): ExhaustedView | undefined {
  if (
    reason !== CHAT_FAILURE.CHANNEL_ASK &&
    reason !== CHAT_FAILURE.CHANNEL_STOP &&
    reason !== CHAT_FAILURE.CONTINUE_LIMIT
  )
    return undefined;
  const mode = settings?.whenExhausted;
  if (
    mode === CHANNEL_WHEN_EXHAUSTED.STOP ||
    (!mode && reason === CHAT_FAILURE.CHANNEL_STOP)
  )
    return EXHAUSTED_VIEW.STOP;
  if (
    reason === CHAT_FAILURE.CONTINUE_LIMIT &&
    mode !== CHANNEL_WHEN_EXHAUSTED.ASK
  )
    return EXHAUSTED_VIEW.LIMIT;
  return EXHAUSTED_VIEW.ASK;
}
