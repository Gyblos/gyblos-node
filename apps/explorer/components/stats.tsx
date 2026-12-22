import type { ReactNode } from 'react';

import { feesOf, summarizeChain } from '../lib/chain-shape';
import { amountPoints, sidePoints, valuePoints } from '../lib/chart-points';
import { getCompleteDays } from '../lib/collector';
import {
  ALL_TIME,
  CHAIN_NOTES,
  STATS,
  UNAVAILABLE,
  WHOLE_DAYS_NOTE,
  WINDOW,
  type BucketUnit,
} from '../lib/constants';
import {
  buyersFigure,
  countFigure,
  figureLabel,
  floorFigure,
  rateFigure,
  sidesFigure,
  usdcFigure,
} from '../lib/figures';
import { count, percent } from '../lib/format';
import type { RangeDays } from '../lib/range';
import { requestNetwork } from '../lib/request-network';
import { statsRows } from '../lib/stats-rows';
import { summarizeUsage } from '../lib/usage';
import { SIDE_SERIES } from './activity';
import { readPeriod, type Period } from './activity-report';
import { Flow } from './board/animated-number';
import { BarChart, BarChartCard } from './board/bar-chart-card';
import type { ChartPoint } from './board/constants';
import { CardNote, FigureStrip, SideLegend, Sides } from './board/figure-strip';
import { IconLabel } from './board/icon';
import { DataTable, type Column } from './data-table';
import {
  BackToBuyerIcon,
  BuyersIcon,
  ChannelIcon,
  DateIcon,
  FeesIcon,
  PaidOutIcon,
  RequestsIcon,
  SettledIcon,
  SuccessIcon,
  TokensIcon,
} from './icons';
import { MarkTile } from './mark-tile';
import { payoutsRead } from './payouts-read';
import { Amount } from './transactions';
import { EmptyPanel, NONE, PAIR, Section, Unavailable } from './ui';

const UNIT_TEXT: Record<BucketUnit, { title: string; column: string }> = {
  [WINDOW.units.HOUR]: { title: 'Hour by hour', column: 'Hour' },
  [WINDOW.units.DAY]: { title: 'Day by day', column: 'Day' },
  [WINDOW.units.WEEK]: { title: 'Week by week', column: 'Week' },
  [WINDOW.units.MONTH]: { title: 'Month by month', column: 'Month' },
  [WINDOW.units.YEAR]: { title: 'Year by year', column: 'Year' },
};
const STEADY_COLUMNS: readonly Column[] = [
  { label: 'Paid requests', right: true },
  { label: 'Free requests', right: true },
  { label: 'Settled', right: true },
  { label: 'Paid to sellers', right: true },
  { label: 'Fees', right: true },
  { label: 'Channels opened', right: true },
];

const unindexed = (points: readonly ChartPoint[]) =>
  points.map((point) =>
    point.values[0] === null
      ? { ...point, note: CHAIN_NOTES.unindexed }
      : point,
  );

function UsageCharts({ period }: { period: Period }) {
  const usage = summarizeUsage({ days: period.usage ?? [] });
  const cards = [
    {
      icon: RequestsIcon,
      label: 'Requests',
      kind: 'count' as const,
      paid: usage.paid.requests,
      free: usage.free.requests,
      points: sidePoints(
        period.slots,
        period.usage,
        (side) => side.requests.headline,
      ),
    },
    {
      icon: TokensIcon,
      label: 'Output tokens',
      kind: 'compact' as const,
      paid: usage.paid.outputTokens,
      free: usage.free.outputTokens,
      points: sidePoints(
        period.slots,
        period.usage,
        (side) => side.tokens.output,
      ),
    },
  ];
  return cards.map(({ icon, label, kind, paid, free, points }) => (
    <BarChartCard
      key={label}
      label={<IconLabel icon={icon}>{label}</IconLabel>}
      value={
        <Sides
          value={sidesFigure(countFigure(paid), countFigure(free), true)}
        />
      }
      legend={<SideLegend />}
    >
      <BarChart
        label={label}
        points={points}
        series={SIDE_SERIES}
        kind={kind}
        height={STATS.chartHeight}
        {...(period.usage ? {} : { empty: UNAVAILABLE })}
      />
    </BarChartCard>
  ));
}

async function ChainCharts({ period }: { period: Period }) {
  const { chain, slots } = period;
  const note = await payoutsRead(chain);
  const { totals } = summarizeChain(chain);
  const empty = chain.error ? { empty: UNAVAILABLE } : {};
  return (
    <>
      <BarChartCard
        label={<IconLabel icon={PaidOutIcon}>Paid to sellers</IconLabel>}
        value={
          <span className="text-money">
            <Flow
              figure={floorFigure(
                usdcFigure(period.paid.total),
                period.paid.complete,
              )}
            />
          </span>
        }
        legend={note ? <CardNote>{note}</CardNote> : null}
      >
        <BarChart
          label="Paid to sellers"
          points={unindexed(amountPoints(slots, period.paid.points))}
          series={[{ tone: 'money' }]}
          kind="usdc"
          height={STATS.chartHeight}
          {...empty}
        />
      </BarChartCard>
      <BarChartCard
        label={<IconLabel icon={ChannelIcon}>Channels opened</IconLabel>}
        value={
          <Flow
            figure={floorFigure(
              countFigure(chain.error ? null : totals.opens),
              period.paid.complete,
            )}
          />
        }
      >
        <BarChart
          label="Channels opened"
          points={unindexed(
            valuePoints(slots, (index) => ({
              values: [period.flows[index]?.opens ?? null],
            })),
          )}
          series={[{ tone: 'chart' }]}
          kind="count"
          height={STATS.chartHeight}
          {...empty}
        />
      </BarChartCard>
    </>
  );
}

async function Totals({ period, days }: { period: Period; days: RangeDays }) {
  const { network } = await requestNetwork();
  const complete = await getCompleteDays(days, network);
  const usage = summarizeUsage({ days: period.usage ?? [] });
  const { totals, feeShare } = summarizeChain(period.chain);
  const money = (atomic: bigint) => (
    <Flow
      figure={floorFigure(
        usdcFigure(period.chain.error ? null : atomic),
        period.paid.complete,
      )}
    />
  );
  const lifetime = days === ALL_TIME;
  const buyers = (side: 'paid' | 'free') => {
    const counts = complete.buyerTotals?.[side];
    return buyersFigure(
      (lifetime ? counts?.allTime : counts?.newInRange) ?? null,
    );
  };
  return (
    <FigureStrip
      items={[
        {
          icon: SuccessIcon,
          label: 'Success',
          value: (
            <Sides
              value={sidesFigure(
                rateFigure(usage.paid.successRate),
                rateFigure(usage.free.successRate),
              )}
            />
          ),
        },
        {
          icon: BuyersIcon,
          label: `${lifetime ? 'Buyers' : 'New buyers'}, ${WHOLE_DAYS_NOTE}`,
          value: (
            <Sides value={sidesFigure(buyers('paid'), buyers('free'), true)} />
          ),
        },
        { icon: SettledIcon, label: 'Settled', value: money(totals.settled) },
        {
          icon: FeesIcon,
          label: 'Fees',
          value: money(feesOf(totals)),
          ...(feeShare && period.paid.complete
            ? { note: percent(feeShare) }
            : {}),
        },
        {
          icon: BackToBuyerIcon,
          label: 'Back to buyers',
          value: money(totals.refunded),
        },
      ]}
    />
  );
}

const sideText = (value: number | null) => figureLabel(countFigure(value));
const plain = (value: number | null): ReactNode =>
  value === null ? NONE : count(value);

function Breakdown({ period }: { period: Period }) {
  const { title, column } = UNIT_TEXT[period.window.unit];
  const rows = statsRows(period.slots, period.usage, period.flows);
  return (
    <Section title={title}>
      {rows.length ? (
        <DataTable
          label={title}
          columns={[{ label: column }, ...STEADY_COLUMNS]}
          rows={rows.map((row) => ({
            key: row.id,
            cells: [
              row.label,
              plain(row.paid),
              plain(row.free),
              <Amount key="settled" value={row.settled} />,
              <span key="paid-out" className="text-money">
                <Amount value={row.paidOut} />
              </span>,
              <Amount key="fees" value={row.fees} />,
              plain(row.opens),
            ],
            item: {
              mark: <MarkTile icon={DateIcon} />,
              title: row.label,
              detail: period.usage
                ? `${sideText(row.paid)} paid, ${sideText(row.free)} free`
                : UNAVAILABLE,
              value: (
                <span className="text-money">
                  <Amount value={row.paidOut} />
                </span>
              ),
              ...(row.opens
                ? {
                    note: `${count(row.opens)} ${row.opens === 1 ? 'channel' : 'channels'}`,
                  }
                : {}),
            },
          }))}
        />
      ) : (
        <EmptyPanel>No activity recorded in this range.</EmptyPanel>
      )}
    </Section>
  );
}

export async function Stats({ days }: { days: RangeDays }) {
  const period = await readPeriod(days);
  if (!period.usage && period.chain.error) return <Unavailable />;
  return (
    <>
      <div className={PAIR}>
        <UsageCharts period={period} />
        <ChainCharts period={period} />
      </div>
      <div className="mt-3 lg:mt-4">
        <Totals period={period} days={days} />
      </div>
      <Breakdown period={period} />
    </>
  );
}
