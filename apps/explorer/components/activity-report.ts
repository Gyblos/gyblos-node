import { cache } from 'react';

import { dailyPayouts } from '../lib/chain-shape';
import { getChainStats } from '../lib/chain-stats';
import { getWindowNetwork } from '../lib/collector';
import { ALL_TIME } from '../lib/constants';
import { usdcDecimal, type ZoneFormat } from '../lib/format';
import {
  comparableSource,
  firstShown,
  observedBaseline,
  overviewActivity,
} from '../lib/overview-activity';
import { payoutNotes } from '../lib/period-bars';
import {
  elapsedWindow,
  previousRange,
  previousWindow,
  windowSlots,
  type RangeDays,
  type Slot,
  type StatsWindow,
} from '../lib/range';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';
import type { FlowValue } from './board/animated-number';
import { delta } from './board/delta';

type PeriodKind = 'current' | 'elapsed' | 'previous';

function periodWindow(
  kind: PeriodKind,
  window: StatsWindow,
  now: number,
): StatsWindow {
  if (kind === 'current') return window;
  const elapsed = elapsedWindow(window, now);
  return kind === 'elapsed' ? elapsed : previousWindow(elapsed);
}

const readPeriod = cache(async (days: RangeDays, kind: PeriodKind) => {
  const range = await requestWindow(days);
  const window = periodWindow(kind, range.window, range.now);
  const slots =
    kind === 'current'
      ? range.slots
      : windowSlots(window, range.format.zone, range.now);
  const { network: selectedNetwork } = await requestNetwork();
  const [source, chain] = await Promise.all([
    getWindowNetwork(window, slots, true, selectedNetwork),
    getChainStats(window, slots, true, selectedNetwork),
  ]);
  const first =
    days === ALL_TIME ? firstShown(source?.days ?? null, chain.days) : 0;
  const raw = slots.slice(first);
  const shown = raw.map((slot, index) => {
    const note = source?.days[first + index]?.note;
    return note ? { ...slot, note } : slot;
  });
  const dates = shown.map((slot) => slot.day);
  const network = source && { ...source, days: source.days.slice(first) };
  const onChain = { ...chain, days: chain.days.slice(first) };
  const paid = dailyPayouts(dates, onChain);
  return {
    now: range.now,
    slots: shown,
    dates,
    source: network,
    chain: onChain,
    activity: overviewActivity(dates, network),
    paid,
    paidNotes: payoutNotes(raw, paid.points),
  };
});

type Period = Awaited<ReturnType<typeof readPeriod>>;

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

function metrics(
  period: Period,
  compared: Period,
  previous: Period,
  days: RangeDays,
  comparable: boolean,
) {
  const comparison = `vs ${previousRange(days)}`;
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
      value !== null && baseline !== null && comparable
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

function totals({ activity, paid }: Period) {
  const total = (value: FlowValue) => ({
    total: value,
    change: null,
    comparison: null,
  });
  return {
    tokens: total(activity.tokens),
    requests: total(activity.requests),
    paidOut: total(paid.total === null ? null : usdcDecimal(paid.total)),
  };
}

export async function readComparison(days: RangeDays) {
  if (days === ALL_TIME) {
    const period = await readPeriod(days, 'current');
    return { period, baseline: null, metrics: totals(period) };
  }
  const [period, compared, previous] = await Promise.all([
    readPeriod(days, 'current'),
    readPeriod(days, 'elapsed'),
    readPeriod(days, 'previous'),
  ]);
  const comparable =
    comparableSource(compared.source, previous.source) !== null;
  return {
    period,
    baseline: { compared, previous, comparable },
    metrics: metrics(period, compared, previous, days, comparable),
  };
}
