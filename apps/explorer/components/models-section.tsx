// Owns the Models section: one row per model as published, with what is offered now (sellers, lowest
// paid prices, context) next to what was served over the range (completed requests, cancellations, the
// first token as the seller and the buyer measured it, and the engine's speed), free and paid apart.
import { getCompleteDays, getWindowModels } from '../lib/collector';
import { DISPLAY, PAGING, PRICE_GROUPS } from '../lib/constants';
import { getDiscovery } from '../lib/discovery-render';
import {
  count,
  latencyMs,
  percent,
  pricePerMtok,
  tokensPerSecond,
} from '../lib/format';
import {
  categoryFilter,
  modelView,
  type CatalogModels,
} from '../lib/model-catalog';
import {
  completion,
  modelRows,
  type ModelRow,
  type Served,
} from '../lib/model-table';
import { summarizeOffers } from '../lib/offers';
import { rangeOf, tablePager, type ExplorerQuery } from '../lib/paging';
import { requestNetwork } from '../lib/request-network';
import { requestWindow } from '../lib/request-window';
import { completeDaysText } from '../lib/usage';
import { CategoryControl } from './category-control';
import { ModelCategories } from './model-categories';
import { pagedRows, Pager } from './pager';
import {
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
  type Column,
} from './ui';

function completedText(side: Served | null) {
  if (!side) return '—';
  const { done, of, ratio } = completion(side);
  return ratio === null
    ? '—'
    : `${count(done)} of ${count(of)} (${percent(ratio)})`;
}

// The lowest paid input and output prices per million tokens (money), or "Free" when only free
// sellers offer it now.
function PriceCells({ now }: { now: ModelRow['now'] }) {
  const free = now?.free ? 'Free' : '—';
  const price = (atomic: bigint | number | null | undefined) =>
    typeof atomic === 'bigint' || typeof atomic === 'number'
      ? pricePerMtok(String(atomic))
      : free;
  return (
    <>
      <td className={moneyCell}>{price(now?.minInput)}</td>
      <td className={moneyCell}>{price(now?.minOutput)}</td>
    </>
  );
}

const TITLE = 'All models';
const orDash = (show: (value: number) => string) => (value: number | null) =>
  value === null ? '—' : show(value);

const MODELS_HEAD: Column[] = [
  prefixedColumn('Model', 'model'),
  ...sideColumns('Sellers now'),
  {
    label: 'Input',
    right: true,
    group: PRICE_GROUPS.lowest,
    sort: 'input',
  },
  {
    label: 'Output',
    right: true,
    group: PRICE_GROUPS.lowest,
    sort: 'output',
  },
  { label: 'Context', right: true, sort: 'context' },
  ...sideColumns('Success'),
  ...sideColumns('Cancelled'),
  ...sideColumns('First token p50'),
  ...sideColumns('Buyer first token p50'),
  ...sideColumns('Speed p50'),
];
const MODEL_SORTS = {
  input: (row: ModelRow) => row.now?.minInput,
  output: (row: ModelRow) => row.now?.minOutput,
  context: (row: ModelRow) => row.now?.context,
};

export async function ModelsSection({ query }: { query: ExplorerQuery }) {
  const days = rangeOf(query, 'models');
  const { network } = await requestNetwork();
  const [discovery, range, complete] = await Promise.all([
    getDiscovery(),
    requestWindow(days),
    getCompleteDays(days, false, network),
  ]);
  const collector = await getWindowModels(range.window, network);
  if (discovery.error && collector.error)
    return <Unavailable title={TITLE} anchors={[PAGING.anchors.models]} />;
  const offersKnown = !discovery.error;
  const listed = modelRows(
    offersKnown ? summarizeOffers(discovery).models : new Map(),
    collector.error ? [] : collector.models,
    complete.error ? [] : complete.models,
  );
  const filter = categoryFilter(discovery.models, listed, query.category);
  const { rows } = filter;
  const page = pagedRows(
    query,
    'models',
    rows,
    offersKnown && !collector.error,
    MODEL_SORTS,
  );
  return (
    <>
      <SectionTitle
        id={PAGING.anchors.models}
        title={TITLE}
        meta="Offered now · Recorded activity"
        range={{ section: 'models', days }}
      />
      <CategoryControl {...filter.choices} />
      <Table
        minWidth={DISPLAY.modelsTable}
        sorting={{ query, table: 'models' }}
        head={MODELS_HEAD}
        empty={
          rows.length
            ? null
            : `No model ${filter.choices.selected ? 'in this category ' : ''}offered now or served in the range.`
        }
        footer={
          <Pager label={TITLE} view={tablePager(query, 'models', page)} />
        }
      >
        {page.rows.map((row) => (
          <ModelRowView
            days={days}
            key={`${row.modelId}:${row.variant}:${row.quantization}`}
            row={row}
            offersKnown={offersKnown}
            models={discovery.models}
          />
        ))}
      </Table>
      <p className="mt-1 text-xs text-dim">
        First token is measured by the seller. Buyer first token:{' '}
        {completeDaysText(days)}.
      </p>
      {discovery.datedAt ? (
        <p className="mt-1 text-xs text-dim">
          Offers as of {range.format.zoned(discovery.datedAt)}.
        </p>
      ) : null}
      {offersKnown ? null : (
        <p className="mt-1 text-xs text-dim">
          The discovery index could not be read: what is offered now is unknown.
        </p>
      )}
      {collector.error ? (
        <p className="mt-1 text-xs text-dim">
          The metrics collector did not answer: what was served is unknown.
        </p>
      ) : null}
    </>
  );
}

// One model: what is offered now, then what was served on each side. Without the discovery index's
// answer, what is offered now reads unknown, never "not offered".
function ModelRowView({
  days,
  row,
  offersKnown,
  models,
}: {
  days: ExplorerQuery['days'];
  row: ModelRow;
  offersKnown: boolean;
  models: CatalogModels;
}) {
  return (
    <tr className="border-t border-line">
      <td className={td}>
        <ModelName
          days={days}
          modelId={row.modelId}
          variant={row.variant}
          quantization={row.quantization}
          models={models}
        />
        <ModelCategories
          categories={modelView(models, row.modelId).categories}
        />
      </td>
      {row.now ? (
        <SideCells
          free={row.now.free}
          paid={row.now.sellers - row.now.free}
          show={count}
        />
      ) : (
        <td className={`${numberCell} text-center`} colSpan={2}>
          {offersKnown ? 'Not offered now' : '—'}
        </td>
      )}
      <PriceCells now={row.now} />
      <td className={numberCell}>{row.now ? count(row.now.context) : '—'}</td>
      <SideCells free={row.free} paid={row.paid} show={completedText} />
      <SideCells
        free={row.free?.cancelled ?? null}
        paid={row.paid?.cancelled ?? null}
        show={orDash(count)}
      />
      <SideCells
        free={row.free?.firstToken ?? null}
        paid={row.paid?.firstToken ?? null}
        show={latencyMs}
      />
      <SideCells
        free={row.seen.free?.buyerFirstToken ?? null}
        paid={row.seen.paid?.buyerFirstToken ?? null}
        show={latencyMs}
      />
      <SideCells
        free={row.free?.tokensPerSecond ?? null}
        paid={row.paid?.tokensPerSecond ?? null}
        show={tokensPerSecond}
      />
    </tr>
  );
}
