import type { HomeEnvironment } from '@gyblos/config/home';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';

import type { DesktopChannelList } from '../channels-model';

export async function desktopChannelList(options: {
  environment: HomeEnvironment;
  now(): number;
  solLamports(): Promise<string | null>;
  requested(): Promise<ReadonlySet<string>>;
}): Promise<DesktopChannelList> {
  const [rows, solLamports, requested] = await Promise.all([
    listBuyerChannels(options.environment, options.now()),
    options.solLamports().catch(() => null),
    options.requested(),
  ]);
  const channels = rows.map((row) => ({
    ...row,
    withdrawRequested: requested.has(row.channelId),
  }));
  return { channels, solLamports };
}
