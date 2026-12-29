import type { HomeEnvironment } from '@gyblos/config/home';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';

import {
  DESKTOP_CHANNELS,
  type DesktopChannelList,
  type ElsewhereChannel,
} from '../channels-model';

export async function desktopChannelList(options: {
  environment: HomeEnvironment;
  now(): number;
  solLamports(): Promise<string | null>;
  requested(): Promise<ReadonlySet<string>>;
  elsewhere(): Promise<ElsewhereChannel[] | null>;
}): Promise<DesktopChannelList> {
  const [rows, solLamports, requested, found] = await Promise.all([
    listBuyerChannels(options.environment, options.now()),
    options.solLamports().catch(() => null),
    options.requested(),
    options.elsewhere().catch(() => null),
  ]);
  const channels = rows.map((row) => ({
    ...row,
    withdrawRequested: requested.has(row.channelId),
  }));
  const elsewhere =
    found && found.length <= DESKTOP_CHANNELS.MAX_ELSEWHERE ? found : undefined;
  return { channels, solLamports, ...(elsewhere && { elsewhere }) };
}
