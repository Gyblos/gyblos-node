import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import type { ChannelSettings } from '../channel-settings';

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

export function usdcDigits(atomic: string) {
  const [whole = '0', fraction = ''] = atomicToUsdc(BigInt(atomic)).split('.');
  return whole + '.' + fraction.padEnd(2, '0');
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
