import { address, type Address } from '@solana/kit';
import type { Network } from '@x402/core/types';
import { discoverChannelsByRentPayer } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

type ChannelStatus =
  (typeof UPTO_CHANNEL_ACCOUNT.statuses)[keyof typeof UPTO_CHANNEL_ACCOUNT.statuses];
const STATUSES: readonly ChannelStatus[] = Object.values(
  UPTO_CHANNEL_ACCOUNT.statuses,
);

export interface BatchChannelAccount {
  owner: string;
  data: [string, 'base64'];
}

export function batchChannelState(
  getAccountInfo: (channelId: string) => Promise<BatchChannelAccount | null>,
  options: { network: Network; rentPayer: Address },
) {
  return async (
    channelId: string,
  ): Promise<
    | { status: ChannelStatus; depositAtomic: string; settledAtomic: string }
    | undefined
  > => {
    const account = await getAccountInfo(channelId);
    if (!account) return undefined;
    const [found] = await discoverChannelsByRentPayer(
      {
        getProgramAccounts: async () => [
          {
            pubkey: address(channelId),
            account: { ...account, owner: address(account.owner) },
          },
        ],
      },
      options.network,
      options.rentPayer,
    );
    const channel =
      found?.channelId === channelId &&
      found.channel.rentPayer === options.rentPayer
        ? found.channel
        : undefined;
    const status = STATUSES.find((known) => known === channel?.status);
    if (!channel || status === undefined) return undefined;
    return {
      status,
      depositAtomic: String(channel.deposit),
      settledAtomic: String(channel.settlement.settled),
    };
  };
}
