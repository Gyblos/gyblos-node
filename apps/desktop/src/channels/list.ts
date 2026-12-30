import type { HomeEnvironment } from '@gyblos/config/home';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';

import type { DesktopChannelList } from '../channels-model';
import { channelsAsRead } from './as-read';
import type { JournalRow, WalletReading } from './scans';

export async function desktopChannelList(options: {
  environment: HomeEnvironment;
  now(): number;
  solLamports(): Promise<string | null>;
  requested(): Promise<ReadonlySet<string>>;
  reading(rows: readonly JournalRow[]): Promise<WalletReading>;
}): Promise<DesktopChannelList> {
  const before = await listBuyerChannels(options.environment, options.now());
  const [solLamports, requested, { found, reused }] = await Promise.all([
    options.solLamports().catch(() => null),
    options.requested(),
    options.reading(before),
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
    ...(reused && { reused }),
  };
}
