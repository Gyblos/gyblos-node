import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

export const {
  OPEN: CHANNEL_OPEN,
  CLOSING: CHANNEL_CLOSING,
  DISTRIBUTED: CHANNEL_DISTRIBUTED,
} = UPTO_CHANNEL_ACCOUNT.statuses;

export function channelReads(
  status: (
    channelId: string,
  ) => Promise<number | undefined> | number | undefined,
) {
  let slot = 0n;
  let frozen = false;
  let ahead = 0n;
  return {
    async read(channelId: string) {
      if (!frozen) slot++;
      const at = slot + ahead;
      const found = await status(channelId);
      return found === undefined
        ? undefined
        : { status: found, settled: 0n, slot: at };
    },
    aheadBy: (slots: bigint) => {
      ahead = slots;
    },
    freeze: (value: boolean) => {
      frozen = value;
    },
  };
}
