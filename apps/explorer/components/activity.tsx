import {
  amountPoints,
  periodText,
  sidePoints,
  valuePoints,
} from '../lib/chart-points';
import type { Totals } from '../lib/collector-shape';
import { ACTIVITY, CHAIN_NOTES, UNAVAILABLE } from '../lib/constants';
import { getDiscovery } from '../lib/discovery-render';
import {
  countFigure,
  floorFigure,
  sidesFigure,
  usdcFigure,
} from '../lib/figures';
import type { ExplorerQuery } from '../lib/paging';
import { summarizeUsage } from '../lib/usage';
import { readOnline, readPeriod, type Period } from './activity-report';
import { ActivityTabs, type ActivityView } from './activity-tabs';
import type { ChartSeries } from './board/bar-chart-card';
import type { FlowKind } from './board/constants';
import { payoutsRead } from './payouts-read';
import { Unavailable } from './ui';

export const SIDE_SERIES: readonly ChartSeries[] = [
  { tone: 'chart', name: 'paid' },
  { tone: 'free', name: 'free' },
];
const tokens = (side: Totals) => side.tokens.input + side.tokens.output;

export function sideView(
  period: Period,
  pick: (side: Totals) => number,
  read: (side: { requests: number | null; tokens: number }) => number | null,
) {
  const usage = summarizeUsage({ days: period.usage ?? [] });
  return {
    figure: sidesFigure(
      countFigure(read(usage.paid)),
      countFigure(read(usage.free)),
      true,
    ),
    points: sidePoints(period.slots, period.usage, pick),
    series: SIDE_SERIES,
    ...(period.usage ? {} : { empty: UNAVAILABLE }),
  };
}

export function paidView(period: Period) {
  const points = amountPoints(period.slots, period.paid.points);
  const total = floorFigure(
    usdcFigure(period.paid.total),
    period.paid.complete,
  );
  return {
    figure: total && { single: total },
    points: points.map((point) =>
      point.values[0] === null
        ? { ...point, note: CHAIN_NOTES.unindexed }
        : point,
    ),
    series: [{ tone: 'money' as const }],
    kind: 'usdc' as FlowKind,
    ...(period.chain.error ? { empty: UNAVAILABLE } : {}),
  };
}

export async function onlineView(query: ExplorerQuery) {
  const [period, online, snapshot] = await Promise.all([
    readPeriod(query.days),
    readOnline(query.days),
    getDiscovery(),
  ]);
  const now = snapshot.error ? null : countFigure(snapshot.sellers.length);
  return {
    figure: now ? { single: now } : null,
    points: valuePoints(period.slots, (index) => {
      const reading = online.readings[index];
      return {
        values: [reading?.value ?? null],
        ...(reading?.note ? { note: reading.note } : {}),
      };
    }),
    series: [{ tone: 'chart' as const }],
    kind: 'average' as FlowKind,
    ...(online.error ? { empty: UNAVAILABLE } : {}),
  };
}

export async function Activity({ query }: { query: ExplorerQuery }) {
  const [period, online] = await Promise.all([
    readPeriod(query.days),
    onlineView(query),
  ]);
  if (!period.usage && period.chain.error) return <Unavailable />;
  const note = await payoutsRead(period.chain);
  const views: ActivityView[] = [
    {
      metric: 'tokens',
      label: 'Tokens',
      kind: 'compact',
      ...sideView(period, tokens, (side) =>
        side.requests === null ? null : side.tokens,
      ),
    },
    {
      metric: 'requests',
      label: 'Requests',
      kind: 'count',
      ...sideView(
        period,
        (side) => side.requests.headline,
        (side) => side.requests,
      ),
    },
    { metric: 'paidOut', label: 'Paid to sellers', note, ...paidView(period) },
    { metric: 'online', label: 'Sellers online', ...online },
  ];
  return (
    <ActivityTabs
      views={views}
      initial={query.metric ?? ACTIVITY.metrics[0]}
      period={periodText(period.window.unit, period.slots)}
    />
  );
}
