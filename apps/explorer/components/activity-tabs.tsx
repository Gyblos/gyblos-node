'use client';

import { useState } from 'react';

import { ACTIVITY, type ActivityMetric } from '../lib/constants';
import {
  BarChart,
  BarChartCard,
  type ChartSeries,
} from './board/bar-chart-card';
import { BarSpark } from './board/bar-spark';
import type {
  ChartPoint,
  FlowKind,
  SidesFigure,
  Tone,
} from './board/constants';
import { cx } from './board/cx';
import {
  CardNote,
  FACT_PAD,
  FACT_VALUE,
  SideLegend,
  Sides,
} from './board/figure-strip';
import { IconLabel, type Drawing } from './board/icon';
import { SLIDE_TRACK, SlideHighlight } from './board/slide-highlight';
import { PaidOutIcon, RequestsIcon, SellersIcon, TokensIcon } from './icons';

export interface ActivityView {
  metric: ActivityMetric;
  label: string;
  figure: SidesFigure | null;
  points: readonly ChartPoint[];
  series: readonly ChartSeries[];
  kind: FlowKind;
  empty?: string;
  note?: string | null;
}

const CHART_HEIGHT = 164;
const ICONS: Record<ActivityMetric, Drawing> = {
  tokens: TokensIcon,
  requests: RequestsIcon,
  paidOut: PaidOutIcon,
  online: SellersIcon,
};

const tones = (view: ActivityView): Tone[] =>
  view.series.map((series) => series.tone);

function keepMetric(metric: ActivityMetric) {
  const url = new URL(location.href);
  if (metric === ACTIVITY.metrics[0])
    url.searchParams.delete(ACTIVITY.metricParam);
  else url.searchParams.set(ACTIVITY.metricParam, metric);
  history.replaceState(history.state, '', url);
}

function MetricTab({
  view,
  active,
  onSelect,
}: {
  view: ActivityView;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-active={active ? '' : undefined}
      onClick={onSelect}
      className={cx(
        'group/tab relative grid grid-cols-[minmax(0,1fr)_auto] content-start items-end rounded-lg bg-panel text-left outline-none focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-inset md:rounded-b-none md:bg-transparent',
        'data-active:bg-raised md:data-active:bg-panel md:group-data-slide/slide:data-active:bg-transparent',
        FACT_PAD,
      )}
    >
      <span className="col-start-1 min-w-0 text-muted transition-colors duration-150 group-hover/tab:text-ink">
        <IconLabel icon={ICONS[view.metric]} truncate>
          {view.label}
        </IconLabel>
      </span>
      <span className={cx('col-start-1', FACT_VALUE)}>
        <Sides value={view.figure} />
      </span>
      <span className="col-start-2 row-span-2 row-start-1 mb-[5px] opacity-55 transition-opacity duration-200 group-data-active/tab:opacity-100 max-lg:hidden">
        <BarSpark points={view.points} tones={tones(view)} />
      </span>
    </button>
  );
}

export function ActivityTabs({
  views,
  initial,
  period,
}: {
  views: readonly ActivityView[];
  initial: ActivityMetric;
  period: string;
}) {
  const [metric, setMetric] = useState(initial);
  const view = views.find((option) => option.metric === metric) ?? views[0];
  if (!view) return null;
  const select = (next: ActivityMetric) => {
    setMetric(next);
    keepMetric(next);
  };
  return (
    <div data-surface="" className="rounded-lg md:overflow-hidden">
      <div
        role="group"
        aria-label="Metric"
        className={cx(
          SLIDE_TRACK,
          'mb-2.5 grid grid-cols-2 gap-2.5 md:mb-0 md:grid-cols-4 md:gap-0',
        )}
      >
        <SlideHighlight className="rounded-t-lg rounded-b-none bg-panel max-md:hidden" />
        {views.map((option) => (
          <MetricTab
            key={option.metric}
            view={option}
            active={option === view}
            onSelect={() => select(option.metric)}
          />
        ))}
      </div>
      <BarChartCard
        note={period}
        legend={
          view.series.length > 1 ? (
            <SideLegend />
          ) : view.note ? (
            <CardNote>{view.note}</CardNote>
          ) : null
        }
        className="md:rounded-t-none"
      >
        <BarChart
          label={`${view.label}. ${period}`}
          points={view.points}
          series={view.series}
          kind={view.kind}
          height={CHART_HEIGHT}
          {...(view.empty ? { empty: view.empty } : {})}
        />
      </BarChartCard>
    </div>
  );
}
