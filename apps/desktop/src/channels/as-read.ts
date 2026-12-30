import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import type { DesktopChannel, DesktopChannelList } from '../channels-model';

type Reading = {
  returned: readonly string[];
  channels: readonly {
    channelId: string;
    depositAtomic: string;
    heldAtomic: string;
  }[];
};
const less = (first: bigint, second: bigint) =>
  first < second ? first : second;

function leftIn(
  { usedAtomic }: Pick<DesktopChannel, 'usedAtomic'>,
  read: Reading['channels'][number],
) {
  const unspent = BigInt(read.depositAtomic) - BigInt(usedAtomic);
  const left = less(unspent, BigInt(read.heldAtomic));
  return left > 0n ? left : 0n;
}

export const asLanded = (row: DesktopChannel): DesktopChannel => ({
  ...row,
  depositPending: false,
  refundSettled: false,
  state:
    row.state === BUYER_CHANNEL_STATES.OPENING
      ? BUYER_CHANNEL_STATES.OPEN
      : row.state,
});

export const asReturned = (row: DesktopChannel): DesktopChannel => ({
  ...row,
  depositPending: false,
  refundSettled: true,
  state:
    row.state === BUYER_CHANNEL_STATES.RETURNING
      ? BUYER_CHANNEL_STATES.CLOSED
      : row.state,
});

function rowAsRead(
  row: DesktopChannel,
  read: Reading['channels'][number] | undefined,
  returned: boolean,
): DesktopChannel {
  if (returned) return asReturned(row);
  if (!read) return row;
  const left = leftIn(row, read);
  return {
    ...asLanded(row),
    depositAtomic: String(BigInt(row.usedAtomic) + left),
    returnsAtomic: row.returnsAtomic === null ? null : String(left),
  };
}

export function channelsAsRead(
  rows: readonly DesktopChannel[],
  { returned, channels: read }: Reading,
): Required<Pick<DesktopChannelList, 'channels' | 'elsewhere'>> | null {
  const found = new Map(read.map((item) => [item.channelId, item]));
  const live = rows.filter((row) => row.state !== BUYER_CHANNEL_STATES.CLOSED);
  const named = new Set(live.map((row) => row.channelId));
  const unseen = live.some(({ channelId, depositPending, usedAtomic }) => {
    const item = found.get(channelId);
    return item
      ? BigInt(usedAtomic) > BigInt(item.depositAtomic)
      : !depositPending && !returned.includes(channelId);
  });
  if (unseen) return null;
  const closed = new Map(rows.map((row) => [row.channelId, row]));
  return {
    channels: rows.map((row) =>
      row.state === BUYER_CHANNEL_STATES.CLOSED
        ? row
        : rowAsRead(
            row,
            found.get(row.channelId),
            returned.includes(row.channelId),
          ),
    ),
    elsewhere: read
      .filter(({ channelId }) => !named.has(channelId))
      .map((item) => {
        const row = closed.get(item.channelId);
        return {
          channelId: item.channelId,
          heldAtomic: row ? String(leftIn(row, item)) : item.heldAtomic,
        };
      }),
  };
}
