import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

export const { OPEN: CHANNEL_OPEN, CLOSING: CHANNEL_CLOSING } =
  UPTO_CHANNEL_ACCOUNT.statuses;

export function channelReads(
  status: () => Promise<number | undefined> | number | undefined,
) {
  let slot = 0n;
  let frozen = false;
  return {
    async read() {
      if (!frozen) slot++;
      const at = slot;
      const found = await status();
      return found === undefined ? undefined : { status: found, slot: at };
    },
    freeze: (value: boolean) => {
      frozen = value;
    },
  };
}
