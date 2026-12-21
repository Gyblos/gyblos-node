import {
  Boxes,
  CircleCheck,
  Hash,
  MessagesSquare,
  Timer,
  Wallet,
} from 'lucide-react';

import type { SellerDay } from '../lib/collector-shape';
import { DISPLAY, PAGING, type BucketUnit } from '../lib/constants';
import { getDiscovery } from '../lib/discovery-render';
import { count, pricePerMtok, usdcDecimal } from '../lib/format';
import type { CatalogModels } from '../lib/model-catalog';
import { rangeOf, tablePager, type ExplorerQuery } from '../lib/paging';
import { displayRange } from '../lib/range';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';
import {
  modelsNote,
  modelsServedText,
  sellerModelRows,
  sellerProfile,
  sellerTotals,
} from '../lib/seller-profile';
import { getSellerStats, getSellerUtcDays } from '../lib/seller-stats';
import {
  countText,
  dailyRequests,
  firstTextPair,
  firstTokenPair,
  latencyText,
  observedSum,
  periodColumn,
  periodsText,
  rateText,
  sideFigures,
  tokensPerSecondPair,
  tokenTimePair,
  usageMeta,
} from '../lib/usage';
import { Flow } from './board/animated-number';
import { BarChartCard } from './board/bar-chart-card';
import { StatCard } from './board/stat-card';
import { pagedRows, Pager } from './pager';
import {
  EmptyRow,
  ModelName,
  moneyCell,
  numberCell,
  prefixedColumn,
  SectionTitle,
  SideCells,
  sideColumns,
  Table,
  td,
  Unavailable,
} from './ui';
import { UtcBuyersTable } from './utc-days-table';

type Section = Parameters<typeof sideFigures>[0][number];
type Figure = 'requests' | 'successRate' | 'outputTokens';
const FIGURE_TEXT: Record<Figure, (value: never) => string> = {
  requests: countText,
  successRate: rateText,
  outputTokens: countText,
};
function FigureCells({
  free,
  paid,
  figure,
  served = true,
}: {
  free: Section;
  paid: Section;
  figure: Figure;
  served?: boolean;
}) {
  const show = FIGURE_TEXT[figure] as (value: unknown) => string;
  return (
    <SideCells
      free={served ? sideFigures([free])[figure] : null}
      paid={served ? sideFigures([paid])[figure] : null}
      show={(value) => (served ? show(value) : '—')}
    />
  );
}

function RequestCharts({
  days,
  unit,
}: {
  days: SellerDay[];
  unit: BucketUnit;
}) {
  const series = dailyRequests(days);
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
    <div className="mt-4 grid gap-3 md:grid-cols-2">
      <BarChartCard
        title={`Free requests per ${unit}`}
        kind="count"
        total={total('free')}
        points={chart('free')}
        summary={periodsText(series.length, unit)}
      />
      <BarChartCard
        title={`Paid requests per ${unit}`}
        kind="count"
        total={total('paid')}
        points={chart('paid')}
        summary={periodsText(series.length, unit)}
      />
    </div>
  );
}

const PAIR_COLUMNS = [
  firstTextPair,
  firstTokenPair,
  tokenTimePair,
  tokensPerSecondPair,
];

const MODELS_HEAD = [
  prefixedColumn('Model', 'model'),
  { label: 'Context', right: true },
  { label: 'Input / 1M', right: true },
  { label: 'Output / 1M', right: true },
  ...sideColumns('Requests'),
  ...sideColumns('Success'),
  ...sideColumns('End-to-end first token p50 / p95'),
  ...sideColumns('Seller first token p50 / p95'),
  ...sideColumns('Time per token p50 / p95'),
  ...sideColumns('Tokens per second p50 / p5'),
];

function ModelsTable({
  query,
  rows,
  served,
  offersKnown,
  models,
}: {
  query: ExplorerQuery;
  rows: ReturnType<typeof sellerModelRows>;
  served: boolean;
  offersKnown: boolean;
  models: CatalogModels;
}) {
  const shown = pagedRows(query, 'models', rows);
  const figure = (row: (typeof rows)[number], name: Figure) => (
    <FigureCells
      free={row.free}
      paid={row.paid}
      figure={name}
      served={served}
    />
  );
  return (
    <>
      <SectionTitle id={PAGING.anchors.models} title="Models" />
      <p className="-mt-2 mb-3 text-xs text-muted">
        {modelsNote(served, offersKnown)}
      </p>
      <Table
        minWidth={DISPLAY.modelsTable}
        head={MODELS_HEAD}
        footer={
          <Pager label="Models" view={tablePager(query, 'models', shown)} />
        }
      >
        {rows.length ? null : (
          <EmptyRow columns={MODELS_HEAD.length}>
            No models offered now or served in this range.
          </EmptyRow>
        )}
        {shown.rows.map((row) => (
          <tr key={row.key} className="border-t border-line">
            <td className={td}>
              <ModelName
                days={rangeOf(query, 'activity')}
                modelId={row.modelId}
                variant={row.variant}
                quantization={row.quantization}
                models={models}
              />
            </td>
            <td className={numberCell}>
              {row.offer ? count(row.offer.contextTokens) : '—'}
            </td>
            <td className={row.offer ? moneyCell : numberCell}>
              {row.offer
                ? pricePerMtok(row.offer.pricing.inputAtomicPerMtok)
                : '—'}
            </td>
            <td className={row.offer ? moneyCell : numberCell}>
              {row.offer
                ? pricePerMtok(row.offer.pricing.outputAtomicPerMtok)
                : '—'}
            </td>
            {figure(row, 'requests')}
            {figure(row, 'successRate')}
            {PAIR_COLUMNS.map((pair) => (
              <SideCells
                key={pair.name}
                free={served ? pair(row.free) : '—'}
                paid={served ? pair(row.paid) : '—'}
                show={(text) => text}
              />
            ))}
          </tr>
        ))}
      </Table>
    </>
  );
}

function DailyTable({
  query,
  days,
  unit,
}: {
  query: ExplorerQuery;
  days: SellerDay[];
  unit: BucketUnit;
}) {
  const head = [
    { label: periodColumn(unit) },
    ...sideColumns('Requests'),
    ...sideColumns('Success'),
    ...sideColumns('Output tokens'),
  ];
  const active = [...days].reverse();
  const shown = pagedRows(query, 'daily', active);
  return (
    <>
      <SectionTitle id={PAGING.anchors.daily} title={`By ${unit}`} />
      <Table
        minWidth={DISPLAY.dailyTable}
        head={head}
        footer={
          <Pager
            label={`By ${unit}`}
            view={tablePager(query, 'daily', shown)}
          />
        }
      >
        {active.length ? null : (
          <EmptyRow columns={head.length}>No activity in this range.</EmptyRow>
        )}
        {shown.rows.map((day) => (
          <tr key={day.day} className="border-t border-line">
            <td className={`${td} font-mono`}>{day.day}</td>
            <FigureCells free={day.free} paid={day.paid} figure="requests" />
            <FigureCells free={day.free} paid={day.paid} figure="successRate" />
            <FigureCells
              free={day.free}
              paid={day.paid}
              figure="outputTokens"
            />
          </tr>
        ))}
      </Table>
    </>
  );
}

function Figures({
  totals,
  served,
}: {
  totals: ReturnType<typeof sellerTotals>;
  served: number;
}) {
  const { free, paid } = totals;
  return (
    <div className="grid grid-cols-1 gap-3 min-[390px]:grid-cols-2 lg:grid-cols-3">
      <StatCard
        icon={MessagesSquare}
        label="Requests"
        sides={{
          free: <Flow value={free.requests} kind="count" />,
          paid: <Flow value={paid.requests} kind="count" />,
        }}
      />
      <StatCard
        icon={CircleCheck}
        label="Success"
        sides={{
          free: <Flow value={free.successRate} kind="percent" />,
          paid: <Flow value={paid.successRate} kind="percent" />,
        }}
        hint="Completed requests out of completed and failed ones. Cancellations are not counted as failures."
      />
      <StatCard
        icon={Hash}
        label="Output tokens"
        sides={{
          free: <Flow value={free.outputTokens} kind="count" />,
          paid: <Flow value={paid.outputTokens} kind="count" />,
        }}
      />
      <StatCard
        icon={Timer}
        label="Seller first token p50"
        sides={{
          free: latencyText(free.firstToken),
          paid: latencyText(paid.firstToken),
        }}
      />
      <StatCard
        icon={Wallet}
        label="Authorized (paid)"
        value={<Flow value={usdcDecimal(totals.authorized)} kind="usdc" />}
        caption="Usage both sides signed for, not settled USDC"
        money
      />
      <StatCard
        icon={Boxes}
        label="Models served"
        value={modelsServedText(served)}
        caption="Models with requests in the range"
      />
    </div>
  );
}

export async function SellerActivity({
  nodeId,
  query,
}: {
  nodeId: string;
  query: ExplorerQuery;
}) {
  const days = rangeOf(query, 'activity');
  const { network } = await requestNetwork();
  const [range, snapshot, utc] = await Promise.all([
    requestWindow(days),
    getDiscovery(),
    getSellerUtcDays(nodeId, days, network),
  ]);
  const { format } = range;
  const unit = range.window.unit;
  const stats = await getSellerStats(
    nodeId,
    range.window,
    range.slots,
    true,
    network,
  );
  const offers = snapshot.error ? [] : sellerProfile(nodeId, snapshot).offers;
  const totals = sellerTotals(stats.days);
  return (
    <>
      {stats.error ? (
        <Unavailable
          title={`Activity, ${displayRange(days)}`}
          anchors={[PAGING.anchors.daily]}
        />
      ) : (
        <>
          <SectionTitle
            title="Activity"
            meta={usageMeta(days, stats.aggregatedAt, false, format)}
            range={{ section: 'activity', days }}
          />
          <Figures totals={totals} served={stats.models.length} />
          <p className="mt-2 text-xs text-dim">
            No earned total is shown: there is no per-seller on-chain total yet.
            Payouts are listed per transaction below.
          </p>
          <RequestCharts days={stats.days} unit={unit} />
        </>
      )}
      <ModelsTable
        query={query}
        rows={sellerModelRows(offers, stats.models)}
        served={!stats.error}
        offersKnown={!snapshot.error}
        models={snapshot.models}
      />
      {stats.error ? null : (
        <DailyTable query={query} days={totals.active} unit={unit} />
      )}
      {utc.error ? null : (
        <UtcBuyersTable query={query} rows={utc.days} days={days} />
      )}
    </>
  );
}
