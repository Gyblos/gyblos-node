import { cache } from 'react';

import { dailyPayouts } from '../lib/chain-shape';
import { getChainStats } from '../lib/chain-stats';
import { getWindowNetwork } from '../lib/collector';
import { ALL_TIME } from '../lib/constants';
import { usdcDecimal, type ZoneFormat } from '../lib/format';
import {
  firstCaptured,
  fullyMeasured,
  observedBaseline,
  overviewActivity,
} from '../lib/overview-activity';
import {
  previousRange,
  previousWindow,
  windowSlots,
  type RangeDays,
  type Slot,
} from '../lib/range';
import { requestWindow } from '../lib/request-window';
import { delta } from './board/delta';

const readPeriod = cache(async (days: RangeDays, before: boolean) => {
  const range = await requestWindow(days);
  const window = before ? previousWindow(range.window) : range.window;
  const slots = before
    ? windowSlots(window, days, range.format.zone, range.now)
    : range.slots;
  const [source, chain] = await Promise.all([
    getWindowNetwork(window, slots),
    getChainStats(window, slots),
  ]);
  const first = days === ALL_TIME && source ? firstCaptured(source.days) : 0;
  const shown = slots.slice(first).map((slot, index) => {
    const note = source?.days[first + index]?.note;
    return note ? { ...slot, note } : slot;
  });
  const dates = shown.map((slot) => slot.day);
  const network = source && { ...source, days: source.days.slice(first) };
  const onChain = { ...chain, days: chain.days.slice(first) };
  return {
    now: range.now,
    slots: shown,
    dates,
    source: network,
    chain: onChain,
    activity: overviewActivity(dates, network),
    paid: dailyPayouts(dates, onChain),
  };
});

type Period = Awaited<ReturnType<typeof readPeriod>>;

const WEEK = 7;
export const interval = (
  slots: readonly Slot[],
  format: ZoneFormat,
  now: number,
) => {
  const first = slots[0];
  const last = slots.at(-1);
  if (!first || !last) return 'Dates unavailable';
  const end = last.end > now ? 'now' : format.zoned(last.end);
  return `${format.zoned(first.start)} – ${end}`;
};

const allMeasured = (period: Pick<Period, 'source'>) =>
  fullyMeasured(period.source?.days ?? []);

function metrics(
  period: Period,
  compared: Period,
  previous: Period,
  comparisonDays: RangeDays,
) {
  const comparison = `vs ${previousRange(comparisonDays)}`;
  const receipt = (key: 'tokens' | 'requests') => {
    const { activity: current } = compared;
    const baseline = observedBaseline(
      previous.activity[key],
      previous.activity.daysObserved,
      compared.source?.version ?? null,
      previous.source?.version ?? null,
    );
    const value = current[key];
    const change =
      value !== null &&
      baseline !== null &&
      allMeasured(compared) &&
      allMeasured(previous)
        ? delta(value, baseline)
        : null;
    return {
      total: period.activity[key],
      change,
      comparison,
    };
  };
  const recent = compared.paid;
  const earlier = previous.paid;
  return {
    tokens: receipt('tokens'),
    requests: receipt('requests'),
    paidOut: {
      total: period.paid.total === null ? null : usdcDecimal(period.paid.total),
      change:
        recent.complete &&
        earlier.complete &&
        recent.total !== null &&
        earlier.total !== null &&
        earlier.total > 0n
          ? delta(recent.total, earlier.total)
          : null,
      comparison,
    },
  };
}

export async function readComparison(days: RangeDays) {
  const comparisonDays = days === ALL_TIME ? WEEK : days;
  const [period, compared, previous] = await Promise.all([
    readPeriod(days, false),
    readPeriod(comparisonDays, false),
    readPeriod(comparisonDays, true),
  ]);
  return {
    period,
    compared,
    previous,
    metrics: metrics(period, compared, previous, comparisonDays),
  };
}
