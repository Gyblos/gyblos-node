import { cache } from 'react';

import { dailyPayouts } from '../lib/chain-shape';
import { getChainStats } from '../lib/chain-stats';
import { getWindowNetwork } from '../lib/collector';
import { ALL_TIME, CHAIN_NOTES } from '../lib/constants';
import { getSellersOnlineHistory } from '../lib/network-history';
import { firstShown } from '../lib/overview-activity';
import type { RangeDays } from '../lib/range';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';

export const readPeriod = cache(async (days: RangeDays) => {
  const range = await requestWindow(days);
  const { network } = await requestNetwork();
  const [source, chain] = await Promise.all([
    getWindowNetwork(range.window, range.slots, true, network),
    getChainStats(range.window, range.slots, true, network),
  ]);
  const first =
    days === ALL_TIME ? firstShown(source?.days ?? null, chain.days) : 0;
  const slots = range.slots.slice(first);
  const onChain = { ...chain, days: chain.days.slice(first) };
  return {
    ...range,
    slots,
    usage: source ? source.days.slice(first) : null,
    chain: onChain,
    paid: dailyPayouts(
      slots.map((slot) => slot.day),
      onChain,
    ),
  };
});
export type Period = Awaited<ReturnType<typeof readPeriod>>;

export const readOnline = cache(async (days: RangeDays) => {
  const [{ slots }, { network }] = await Promise.all([
    readPeriod(days),
    requestNetwork(),
  ]);
  return getSellersOnlineHistory(slots, network);
});

export const gapNote = (amount: bigint | null) =>
  amount === null ? { note: CHAIN_NOTES.unindexed } : {};
