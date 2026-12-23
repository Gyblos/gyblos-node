import { USAGE_CALENDAR } from './constants';
import { HISTORY_RANGE, type HistoryRange } from './history-constants';
import { historyRangeStart } from './history-presentation';
import type { SpendCharge } from './spend-total';

export type UsageSource = 'Chat' | 'API';
export type UsageEvent = {
  id: string;
  title: string;
  source: UsageSource;
  at: number;
  count?: number;
  tokens: number | null;
  open?: () => void;
};
type UsageRow = Omit<UsageEvent, 'tokens'> & {
  tokens: number;
  count: number;
  measured: number;
};

function summarize(events: readonly UsageEvent[], start: number, now: number) {
  const rows = new Map<string, UsageRow>();
  const totals = { Chat: 0, API: 0, tokens: 0, measured: 0 };
  for (const event of events) {
    if (event.at < start || event.at > now) continue;
    const key = event.source + ':' + event.id;
    const row = rows.get(key) ?? { ...event, count: 0, measured: 0, tokens: 0 };
    row.count += event.count ?? 1;
    row.at = Math.max(row.at, event.at);
    totals[event.source] += event.count ?? 1;
    if (event.tokens !== null) {
      row.tokens += event.tokens;
      row.measured++;
      totals.tokens += event.tokens;
      totals.measured++;
    }
    rows.set(key, row);
  }
  return {
    start,
    totals,
    rows: [...rows.values()].sort((first, second) => second.at - first.at),
  };
}

export function usageReport(
  events: readonly UsageEvent[],
  range: HistoryRange,
  now: number,
) {
  return summarize(events, historyRangeStart(range, now), now);
}

export function previousUsageTotals(
  events: readonly UsageEvent[],
  range: HistoryRange,
  now: number,
) {
  if (range === HISTORY_RANGE.ALL) return null;
  const start = historyRangeStart(range, now);
  return summarize(events, historyRangeStart(range, start), start - 1).totals;
}

export function usageChange(current: number | null, previous: number | null) {
  if (current === null || previous === null) return null;
  if (current === previous) return 0;
  return previous > 0
    ? ((current - previous) / previous) * USAGE_CALENDAR.percentScale
    : null;
}

export function measuredMetric(
  available: boolean,
  current: number | null,
  previous: number | null,
) {
  const value = available ? current : null;
  return { value, change: usageChange(value, previous) };
}

type RequestCost = SpendCharge & {
  model: string;
  at: number;
  tokens: number | null;
};

export function modelUsage(
  events: readonly RequestCost[],
  start: number,
  now: number,
) {
  const groups = new Map<
    string,
    {
      model: string;
      requests: number;
      charges: SpendCharge[];
      tokens: number;
      measured: number;
    }
  >();
  for (const event of events) {
    if (event.at < start || event.at > now) continue;
    const row = groups.get(event.model) ?? {
      model: event.model,
      requests: 0,
      charges: [],
      tokens: 0,
      measured: 0,
    };
    row.requests++;
    if (event.chargeAtomic !== '0') row.charges.push(event);
    if (event.tokens !== null) {
      row.tokens += event.tokens;
      row.measured++;
    }
    groups.set(event.model, row);
  }
  return [...groups.values()].sort(
    (left, right) => right.requests - left.requests,
  );
}
