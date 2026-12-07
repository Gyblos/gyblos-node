import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';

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
      'A new channel with the same seller opens when this one runs out, up to the continue limit.',
  },
  {
    value: CHANNEL_WHEN_EXHAUSTED.ASK,
    title: 'Ask me',
    description:
      'A paid request that needs a new channel stops and asks first.',
  },
  {
    value: CHANNEL_WHEN_EXHAUSTED.STOP,
    title: 'Stop: only use my current channel',
    description:
      'When this channel runs out, requests stop until you change this.',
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
export function continueLimitError(value: string, depositAtomic: string) {
  const atomic = channelDepositAtomic(value);
  if (atomic === null) return 'Enter a valid USDC amount.';
  return atomic < BigInt(depositAtomic)
    ? 'Enter at least ' + fundingAmount(depositAtomic) + '.'
    : '';
}
export function whenExhaustedSummary(settings: ChannelSettings | undefined) {
  const title = WHEN_EXHAUSTED_OPTIONS.find(
    (option) => option.value === settings?.whenExhausted,
  )?.title;
  if (!settings || !title) return undefined;
  return settings.continueBudgetAtomic
    ? title +
        ' · ' +
        usdcDigits(settings.continueBudgetAtomic) +
        ' USDC limit · Managed in Settings'
    : title + ' · Managed in Settings';
}

export const EXHAUSTED_COPY = {
  continued: (seller: string, depositAtomic: string) =>
    'Continued with a new ' +
    usdcDigits(depositAtomic) +
    ' USDC channel with ' +
    seller +
    '.',
  continueLimit: (limitAtomic: string, seller: string) =>
    'Continue limit reached: ' +
    usdcDigits(limitAtomic) +
    ' USDC for new channels with ' +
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
    'Stopped: only your current channel is used. When it runs out, requests stop instead of opening a new channel.',
  sameSeller: 'the same seller',
} as const;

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
