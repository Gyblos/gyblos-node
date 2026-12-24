import { MAINNET } from '@gyblos/config/network';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { ChannelSettings } from '../channel-settings';
import type { BuyerFunding } from './model';

export function refusedInChat(
  funding: BuyerFunding,
  channels: ChannelSettings | undefined,
  automatic: boolean,
) {
  if (funding.channelBlocker === SESSION_CODES.LIMIT)
    return channels?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE;
  return (
    automatic &&
    funding.channelBlocker === SESSION_CODES.REPLACEMENT_REQUIRED &&
    (channels?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.ASK ||
      channels?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP)
  );
}

export function welcomeCovered(item: BuyerFunding | null | undefined) {
  return (
    item?.welcome &&
    item.network === MAINNET &&
    (!item.channelBlocker || item.channelBlocker === SESSION_CODES.LIMIT)
  );
}
