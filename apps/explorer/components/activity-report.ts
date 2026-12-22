import { cache } from 'react';

import { dailyChain, dailyPayouts } from '../lib/chain-shape';
import { getChainStats } from '../lib/chain-stats';
import { getWindowNetwork } from '../lib/collector';
import { ALL_TIME } from '../lib/constants';
import { getSellersOnlineHistory } from '../lib/network-history';
import { firstShown } from '../lib/overview-activity';
import type { RangeDays } from '../lib/range';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';
import { requestsKnown } from '../lib/usage';

const readUsage = cache(async (days: RangeDays) => {
  const { window, slots } = await requestWindow(days);
  const { network } = await requestNetwork();
  return getWindowNetwork(window, slots, true, network);
});

export async function requestsMeasured(days: RangeDays) {
  const source = await readUsage(days);
  return source !== null && requestsKnown(source.days);
}

export const readPeriod = cache(async (days: RangeDays) => {
  const range = await requestWindow(days);
  const { network } = await requestNetwork();
  const [source, chain] = await Promise.all([
    readUsage(days),
    getChainStats(range.window, range.slots, true, network),
  ]);
  const first =
    days === ALL_TIME ? firstShown(source?.days ?? null, chain.days) : 0;
  const slots = range.slots.slice(first);
  const onChain = { ...chain, days: chain.days.slice(first) };
  const dates = slots.map((slot) => slot.day);
  return {
    ...range,
    slots,
    usage: source ? source.days.slice(first) : null,
    chain: onChain,
    paid: dailyPayouts(dates, onChain),
    flows: dailyChain(onChain, dates),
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
