import {
  CircleCheck,
  CircleOff,
  Hash,
  MessagesSquare,
  Timer,
  Wallet,
} from 'lucide-react';

import {
  getCompleteDays,
  type NetworkBuyers,
  type WindowDay,
} from '../lib/collector';
import {
  ALL_TIME,
  DISPLAY,
  PAGING,
  RANGE,
  type BucketUnit,
} from '../lib/constants';
import { getDiscovery } from '../lib/discovery-render';
import { usdcDecimal } from '../lib/format';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import type { RangeDays } from '../lib/range';
import { requestWindow } from '../lib/request-window';
import {
  completeDaysText,
  countText,
  dailyRequests,
  latencyText,
  observedSum,
  periodColumn,
  rateText,
  sideFigures,
  summarizeUsage,
  unservedBaseline,
  unservedTotal,
  type SideFigures,
} from '../lib/usage';
import type { readComparison } from './activity-report';
import { Flow } from './board/animated-number';
import { BarChartCard } from './board/bar-chart-card';
import { delta, type Delta } from './board/delta';
import { StatCard } from './board/stat-card';
import { BuyersCard } from './buyers-card';
import { DemandTable } from './demand-table';
import { pagedRows, Pager } from './pager';
import { StatsBreakdown } from './stats-breakdown';
import { EmptyRow, SideCells, sideColumns, Table, td, Unavailable } from './ui';
import { NetworkUtcDays } from './utc-days-table';

function FigureCells({ free, paid }: { free: SideFigures; paid: SideFigures }) {
  return (
    <>
      <SideCells free={free.requests} paid={paid.requests} show={countText} />
      <SideCells
        free={free.successRate}
        paid={paid.successRate}
        show={rateText}
      />
      <SideCells
        free={free.outputTokens}
        paid={paid.outputTokens}
        show={countText}
      />
      <SideCells
        free={free.firstToken}
        paid={paid.firstToken}
        show={latencyText}
      />
    </>
  );
}
// Each side's change against the span just before the range; none when that span cannot be read.
function changes(
  current: ReturnType<typeof summarizeUsage>,
  previous: ReturnType<typeof summarizeUsage> | null,
) {
  if (!previous) return null;
  const sides = ['free', 'paid'] as const;
  const sidesChange = (
    key: 'requests' | 'outputTokens' | 'successRate' | 'firstToken',
  ) =>
    sides.map((side) => {
      const now = current[side][key];
      const then = previous[side][key];
      if (typeof now !== 'number' || typeof then !== 'number' || then <= 0)
        return null;
      return delta(now, then, key === 'firstToken' ? 'down' : 'up');
    });
  return {
    requests: sidesChange('requests'),
    outputTokens: sidesChange('outputTokens'),
    successRate: sidesChange('successRate'),
    firstToken: sidesChange('firstToken'),
    authorized: [
      current.authorized !== null &&
      previous.authorized !== null &&
      previous.authorized > 0n
        ? delta(current.authorized, previous.authorized)
        : null,
    ],
  };
}

const counted = (value: number | null) => <Flow value={value} kind="count" />;

function UsageCards({
  usage,
  change,
  buyers,
  unserved,
  days,
}: {
  usage: ReturnType<typeof summarizeUsage>;
  change: ReturnType<typeof changes>;
  buyers: NetworkBuyers | null;
  unserved: { total: number | null; change: Delta | null };
  days: RangeDays;
}) {
  const { free, paid } = usage;
  const authorized =
    usage.authorized === null ? null : usdcDecimal(usage.authorized);
  return (
    <div className="grid grid-cols-1 gap-3 min-[390px]:grid-cols-2 lg:grid-cols-4">
      <StatCard
        icon={MessagesSquare}
        label="Requests"
        sides={{
          free: counted(free.requests),
          paid: counted(paid.requests),
        }}
        deltas={change?.requests ?? [null]}
      />
      <StatCard
        icon={CircleCheck}
        label="Success"
        deltas={change?.successRate ?? [null]}
        sides={{
          free: <Flow value={free.successRate} kind="percent" />,
          paid: <Flow value={paid.successRate} kind="percent" />,
        }}
        hint="Completed requests out of completed and failed ones. Cancellations are not counted as failures."
      />
      <BuyersCard
        className="min-[390px]:col-span-2"
        buyers={buyers}
        days={days}
      />
      <StatCard
        icon={Hash}
        label="Output tokens"
        sides={{
          free: counted(free.outputTokens),
          paid: counted(paid.outputTokens),
        }}
        deltas={change?.outputTokens ?? [null]}
      />
      <StatCard
        icon={Timer}
        label="Seller first token p50"
        deltas={change?.firstToken ?? [null]}
        sides={{
          free: latencyText(free.firstToken),
          paid: latencyText(paid.firstToken),
        }}
      />
      <StatCard
        icon={Wallet}
        label="Authorized (paid)"
        hint="Paid usage that buyer and seller both signed for in receipts. It is not settled USDC: that is under Payments."
        value={<Flow value={authorized} kind="usdc" />}
        deltas={change?.authorized ?? [null]}
        money
      />
      <StatCard
        icon={CircleOff}
        label="Unserved demand"
        hint="Requests buyers could not get served: no seller offered the model, or the seller refused."
        value={counted(unserved.total)}
        deltas={[unserved.change]}
        caption={completeDaysText(days)}
      />
    </div>
  );
}

async function readUsage(
  days: RangeDays,
  reportPromise: ReturnType<typeof readComparison>,
) {
  const all = days === ALL_TIME;
  const [report, complete, recent, before, range] = await Promise.all([
    reportPromise,
    getCompleteDays(days),
    all ? getCompleteDays(RANGE.allComparisonDays) : null,
    getCompleteDays(all ? RANGE.allComparisonDays : days, true),
    requestWindow(days),
  ]);
  return {
    report,
    complete,
    unservedChange: unservedDelta(unservedBaseline(recent ?? complete, before)),
    unit: range.window.unit,
  };
}

const unservedDelta = (
  baseline: { current: number; previous: number } | null,
) => (baseline ? delta(baseline.current, baseline.previous, 'down') : null);

function reportChanges(report: Awaited<ReturnType<typeof readComparison>>) {
  const previous = report.comparable ? report.previous.source : null;
  return changes(
    summarizeUsage({ days: report.compared.source?.days ?? [] }),
    previous ? summarizeUsage(previous) : null,
  );
}

const usageFocus = (query: ExplorerQuery) =>
  query.metric === 'tokens' || query.metric === 'requests'
    ? query.metric
    : undefined;

export async function UsageSection({
  query,
  reportPromise,
}: {
  query: ExplorerQuery;
  reportPromise: ReturnType<typeof readComparison>;
}) {
  const days = query.days;
  const discovery = getDiscovery();
  const { report, complete, unit, ...read } = await readUsage(
    days,
    reportPromise,
  );
  const focus = usageFocus(query);
  const snapshot = report.period.source;
  if (!snapshot)
    return (
      <Unavailable
        title="Usage"
        anchors={[PAGING.anchors.daily, PAGING.anchors.demand]}
      />
    );
  const usage = summarizeUsage(snapshot);
  const demand = complete.error ? null : summarizeUsage(complete);
  const models = demand?.demand.length ? (await discovery).models : {};
  const change = reportChanges(report);
  const unserved = {
    total: complete.error ? null : unservedTotal(complete.days),
    change: read.unservedChange,
  };
  return (
    <section aria-labelledby="usage">
      <h2 id="usage" className="mb-5 text-title-2-medium">
        Usage
      </h2>
      {focus && (
        <div className="mb-6">
          <StatsBreakdown
            query={query}
            report={report}
            metric={focus}
            unit={unit}
          />
        </div>
      )}
      <UsageCards
        usage={usage}
        change={change}
        buyers={complete.buyerTotals}
        unserved={unserved}
        days={days}
      />
      <RequestCharts
        days={snapshot.days}
        dates={report.period.dates}
        change={change?.requests ?? null}
        unit={unit}
      />
      {!focus && (
        <>
          <DailyTable query={query} days={usage.active} unit={unit} />
          <NetworkUtcDays query={query} days={complete.days} range={days} />
        </>
      )}
      <DemandTable
        query={query}
        demand={demand?.demand ?? []}
        models={models}
        days={days}
      />
    </section>
  );
}

function RequestCharts({
  days,
  dates,
  change,
  unit,
}: {
  days: WindowDay[];
  dates: string[];
  change: (Delta | null)[] | null;
  unit: BucketUnit;
}) {
  const series = dailyRequests(days, dates);
  const chart = (side: 'free' | 'paid') =>
    series.map((day) => ({
      day: day.day,
      value: day[side],
      amount: day[side],
      detail: day.note,
    }));
  const total = (side: 'free' | 'paid') =>
    observedSum(series.map((day) => day[side]));
  return (
    <div className="mt-6 grid gap-3 sm:mt-8 md:grid-cols-2">
      <BarChartCard
        title={`Free requests per ${unit}`}
        kind="count"
        change={change?.[0]}
        total={total('free')}
        points={chart('free')}
      />
      <BarChartCard
        title={`Paid requests per ${unit}`}
        kind="count"
        change={change?.[1]}
        total={total('paid')}
        points={chart('paid')}
      />
    </div>
  );
}

function DailyTable({
  query,
  days,
  unit,
}: {
  query: ExplorerQuery;
  days: WindowDay[];
  unit: BucketUnit;
}) {
  const page = pagedRows(query, 'daily', [...days].reverse(), true, {
    day: (day) => day.day,
  });
  const head = [
    { label: periodColumn(unit), sort: 'day', ascendingFirst: true },
    ...sideColumns('Requests'),
    ...sideColumns('Success'),
    ...sideColumns('Output tokens'),
    ...sideColumns('Seller first token p50'),
    ...sideColumns('Input tokens'),
  ];
  return (
    <section id={PAGING.anchors.daily} className="mt-10 scroll-mt-4">
      <Table
        heading={<h2 className="text-title-3-medium">By {unit}</h2>}
        compactLabel={`Usage metrics by ${unit}`}
        minWidth={DISPLAY.dailyTable}
        head={head}
        sorting={{ query, table: 'daily' }}
        footer={
          <Pager label={`By ${unit}`} view={tablePager(query, 'daily', page)} />
        }
      >
        {days.length ? null : (
          <EmptyRow columns={head.length}>No activity in this range.</EmptyRow>
        )}
        {page.rows.map((day) => (
          <tr key={day.day} className="border-t border-line">
            <td className={`${td} font-mono`}>{day.day}</td>
            <FigureCells
              free={sideFigures([day.free])}
              paid={sideFigures([day.paid])}
            />
            <SideCells
              free={day.free?.tokens.input ?? null}
              paid={day.paid?.tokens.input ?? null}
              show={(value) => (value === null ? '—' : countText(value))}
            />
          </tr>
        ))}
      </Table>
    </section>
  );
}
