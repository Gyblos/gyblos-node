import type { HomeEnvironment } from '@gyblos/config/home';
import {
  listBuyerChannels,
  type WalletChannels,
} from '@gyblos/node/buyer-channels';

import type { DesktopChannelList } from '../channels-model';
import { channelsAsRead } from './as-read';

export async function desktopChannelList(options: {
  environment: HomeEnvironment;
  now(): number;
  solLamports(): Promise<string | null>;
  requested(): Promise<ReadonlySet<string>>;
  reading(): Promise<WalletChannels | null>;
}): Promise<DesktopChannelList> {
  const [solLamports, requested, found] = await Promise.all([
    options.solLamports().catch(() => null),
    options.requested(),
    options.reading().catch(() => null),
  ]);
  const rows = await listBuyerChannels(options.environment, options.now());
  const channels = rows.map((row) => ({
    ...row,
    withdrawRequested: requested.has(row.channelId),
  }));
  const read = found && channelsAsRead(channels, found);
  return {
    channels,
    solLamports,
    ...(read && { ...read, wallet: found.wallet }),
  };
}
