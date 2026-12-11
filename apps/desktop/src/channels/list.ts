import type { HomeEnvironment } from '@gyblos/config/home';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';

import type { DesktopChannelList } from '../channels-model';

export async function desktopChannelList(options: {
  environment: HomeEnvironment;
  now(): number;
  solLamports(): Promise<string | null>;
}): Promise<DesktopChannelList> {
  const [channels, solLamports] = await Promise.all([
    listBuyerChannels(options.environment, options.now()),
    options.solLamports().catch(() => null),
  ]);
  return { channels, solLamports };
}
