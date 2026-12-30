import type { DesktopChannel, DesktopChannelList } from '../channels-model';
import { liveChannels, openingChannelsAtomic } from './channel-rows';

export function payable(rows: readonly DesktopChannel[], balance: string) {
  let free = BigInt(balance);
  return rows.map((row) => {
    if (!openingChannelsAtomic([row])) return row;
    const deposit = BigInt(row.depositAtomic);
    if (deposit > free) return { ...row, refundSettled: true };
    free -= deposit;
    return row;
  });
}

const byChannel = (rows: readonly DesktopChannel[]) =>
  new Map(
    liveChannels(rows).flatMap((row) =>
      row.channelId ? [[row.channelId, row] as const] : [],
    ),
  );

type LastRead = Pick<DesktopChannelList, 'channels' | 'elsewhere' | 'wallet'>;

function isLanded(row: DesktopChannel, last: DesktopChannel | undefined) {
  if (row.depositPending || row.refundSettled) return false;
  return !last || (last.depositPending && !last.refundSettled);
}

const raised = (row: DesktopChannel, last: DesktopChannel | undefined) => {
  const more = BigInt(row.depositAtomic) - BigInt(last?.depositAtomic ?? '0');
  return last && !last.depositPending && more > 0n ? more : 0n;
};

function asRead(row: DesktopChannel, last = row): DesktopChannel {
  const { depositAtomic, depositPending, refundSettled } = last;
  return { ...row, depositAtomic, depositPending, refundSettled };
}

const overspent = (row: DesktopChannel) =>
  BigInt(row.usedAtomic) >
  (row.depositPending ? 0n : BigInt(row.depositAtomic));

export function channelsSince(
  rows: readonly DesktopChannel[],
  { channels: before, elsewhere = [], wallet }: LastRead,
  shown: string,
) {
  if (!wallet) return null;
  const last = byChannel(before);
  const listed = new Set(before.map((row) => row.channelId));
  const now = byChannel(rows);
  const landed = new Set(
    [...now.values()]
      .filter((row) => isLanded(row, last.get(row.channelId)))
      .map((row) => row.channelId),
  );
  const unexplained =
    rows.some(
      ({ channelId, depositPending }) =>
        !depositPending && !listed.has(channelId) && !landed.has(channelId),
    ) ||
    elsewhere.some(({ channelId }) => landed.has(channelId)) ||
    [...last].some(([id, row]) => !now.has(id) && !row.refundSettled);
  if (unexplained) return null;
  let paid = 0n;
  for (const [id, row] of now)
    paid += landed.has(id)
      ? BigInt(row.depositAtomic)
      : raised(row, last.get(id));
  const left = BigInt(wallet.balanceAtomic) - BigInt(shown);
  if (left !== 0n && left !== paid) return null;
  const known = rows.map((row) => {
    const old = last.get(row.channelId);
    if (landed.has(row.channelId)) return row;
    const { depositAtomic } =
      left !== 0n && raised(row, old) ? row : (old ?? row);
    return { ...asRead(row, old), depositAtomic };
  });
  if (known.some((row) => now.has(row.channelId) && overspent(row)))
    return null;
  const counted = payable(
    left === 0n
      ? known.map((row) =>
          landed.has(row.channelId) ? { ...row, depositPending: true } : row,
        )
      : known,
    shown,
  );
  if (counted.some((row) => landed.has(row.channelId) && row.refundSettled))
    return null;
  return {
    counted,
    channels: counted.map((row, index) =>
      landed.has(row.channelId) ? known[index]! : row,
    ),
  };
}
