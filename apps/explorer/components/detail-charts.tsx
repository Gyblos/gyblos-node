import { latencyChart } from '../lib/chart-points';
import { DETAIL } from '../lib/constants';
import { p95Text } from '../lib/figures';
import type { Histogram } from '../lib/latency';
import type { StatsWindow } from '../lib/range';
import { SIDE_SERIES } from './activity';
import { BarChart, BarChartCard } from './board/bar-chart-card';
import type { ChartPoint } from './board/constants';
import { SideLegend } from './board/figure-strip';
import { IconLabel } from './board/icon';
import { FirstTokenIcon, RequestsIcon } from './icons';

const ALL_LABELS_UP_TO = 6;

export function RequestsCard({
  unit,
  points,
  empty,
}: {
  unit: StatsWindow['unit'];
  points: readonly ChartPoint[];
  empty?: string;
}) {
  const label = `Requests per ${unit}`;
  return (
    <BarChartCard
      label={<IconLabel icon={RequestsIcon}>{label}</IconLabel>}
      legend={<SideLegend />}
    >
      <BarChart
        label={label}
        points={points}
        series={SIDE_SERIES}
        kind="count"
        height={DETAIL.chartHeight}
        {...(empty ? { empty } : {})}
      />
    </BarChartCard>
  );
}

export function FirstTokenCard({
  paid,
  free,
}: {
  paid: Histogram | null;
  free: Histogram | null;
}) {
  const title = 'Requests by time to first token';
  const { points, edges } = latencyChart(paid, free);
  const note = p95Text(paid, free);
  return (
    <BarChartCard
      label={
        <span className="flex flex-wrap items-center gap-x-2">
          <IconLabel icon={FirstTokenIcon}>{title}</IconLabel>
          {note ? (
            <span className="text-xs whitespace-nowrap text-dim">{note}</span>
          ) : null}
        </span>
      }
      legend={<SideLegend />}
    >
      <BarChart
        label={title}
        points={points}
        series={SIDE_SERIES}
        kind="count"
        height={DETAIL.chartHeight}
        ticks={{ wide: 1, phone: points.length > ALL_LABELS_UP_TO ? 2 : 1 }}
        edges={edges}
      />
    </BarChartCard>
  );
}
