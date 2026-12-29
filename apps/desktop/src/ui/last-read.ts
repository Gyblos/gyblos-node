import type { DesktopChannel } from '../channels-model';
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

export function channelsAsBefore(
  rows: readonly DesktopChannel[],
  before: readonly DesktopChannel[],
) {
  const last = byChannel(before);
  const now = byChannel(rows);
  const moved =
    [...now].some(([id, row]) => !row.depositPending && !last.has(id)) ||
    [...last].some(([id, { depositAtomic, refundSettled }]) => {
      const used = now.get(id)?.usedAtomic;
      if (used === undefined) return !refundSettled;
      return BigInt(used) > BigInt(depositAtomic);
    });
  if (moved) return null;
  return rows.map((row) => {
    const { depositAtomic, depositPending, refundSettled } =
      last.get(row.channelId) ?? row;
    return { ...row, depositAtomic, depositPending, refundSettled };
  });
}
