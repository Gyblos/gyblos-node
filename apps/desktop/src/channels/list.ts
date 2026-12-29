import type { HomeEnvironment } from '@gyblos/config/home';
import {
  listBuyerChannels,
  type WalletChannels,
} from '@gyblos/node/buyer-channels';

import type { DesktopChannelList } from '../channels-model';

export async function desktopChannelList(options: {
  environment: HomeEnvironment;
  now(): number;
  solLamports(): Promise<string | null>;
  requested(): Promise<ReadonlySet<string>>;
  elsewhere(): Promise<WalletChannels | null>;
}): Promise<DesktopChannelList> {
  const [solLamports, requested, found] = await Promise.all([
    options.solLamports().catch(() => null),
    options.requested(),
    options.elsewhere().catch(() => null),
  ]);
  const rows = await listBuyerChannels(options.environment, options.now());
  const channels = rows.map((row) => ({
    ...row,
    withdrawRequested: requested.has(row.channelId),
  }));
  return {
    channels,
    solLamports,
    ...(found && {
      elsewhere: found.channels,
      walletAtomic: found.walletAtomic,
    }),
  };
}
