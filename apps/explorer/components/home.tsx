import { Wallet } from 'lucide-react';
import Link from 'next/link';

import { getChainTxs } from '../lib/chain-txs';
import { txRow } from '../lib/chain-txs-shape';
import { getWindowModels } from '../lib/collector';
import type { ModelStat } from '../lib/collector-shape';
import { CHAIN_TXS, HOME } from '../lib/constants';
import { getDiscovery } from '../lib/discovery-render';
import { noPayoutsText } from '../lib/empty-text';
import { countFigure, sidesFigure } from '../lib/figures';
import { short } from '../lib/format';
import { modelView, type CatalogModels } from '../lib/model-catalog';
import { modelHref, modelKey } from '../lib/offers';
import type { ExplorerQuery } from '../lib/paging';
import { requestNetwork } from '../lib/request-network';
import { requestTimeZone } from '../lib/request-time-zone';
import { requestWindow } from '../lib/request-window';
import { cx } from './board/cx';
import { Sides } from './board/figure-strip';
import { RankList, type RankRow } from './board/rank-list';
import { SURFACE } from './board/styles';
import { MarkTile } from './mark-tile';
import { ModelLogo } from './model-logo';
import { Robot } from './robot';
import { sellerLabel } from './seller-cell';
import { Amount, dateText, txContext, type TxContext } from './transactions';
import { CODE, EmptyPanel, Unavailable } from './ui';

const requests = (side: ModelStat['paid']) => side?.requests.headline ?? 0;
const uses = (model: ModelStat) => requests(model.paid) + requests(model.free);

function usedRow(
  model: ModelStat,
  models: Readonly<CatalogModels>,
  query: ExplorerQuery,
): RankRow {
  const { modelId, variant, quantization } = model;
  const paid = requests(model.paid);
  const free = requests(model.free);
  return {
    key: modelKey(model),
    href: modelHref(model, query.days),
    mark: <ModelLogo modelId={modelId} view={modelView(models, modelId)} />,
    title: [modelId, variant, quantization].filter(Boolean).join(' '),
    bars: [
      { value: paid, tone: 'chart' },
      { value: free, tone: 'free' },
    ],
    value: (
      <Sides
        value={sidesFigure(
          paid ? countFigure(paid) : null,
          free ? countFigure(free) : null,
          true,
        )}
      />
    ),
  };
}

export async function MostUsedModels({ query }: { query: ExplorerQuery }) {
  const [{ window }, { network }, snapshot] = await Promise.all([
    requestWindow(query.days),
    requestNetwork(),
    getDiscovery(),
  ]);
  const stats = await getWindowModels(window, network);
  if (stats.error) return <Unavailable />;
  const used = stats.models
    .filter((model) => uses(model) > 0)
    .sort((left, right) => uses(right) - uses(left))
    .slice(0, HOME.rows);
  if (!used.length)
    return <EmptyPanel>No requests recorded in this range.</EmptyPanel>;
  return (
    <RankList
      rows={used.map((model) => usedRow(model, snapshot.models, query))}
    />
  );
}

function Payout({
  row,
  context,
}: {
  row: ReturnType<typeof txRow>;
  context: TxContext;
}) {
  const nodeId = row.seller?.nodeId;
  return (
    <li>
      <Link
        href={row.href}
        className="grid h-10 grid-cols-[24px_minmax(0,1fr)_auto_64px] items-center gap-3 px-3.5 transition-colors duration-120 hover:bg-ink/4 md:grid-cols-[24px_minmax(0,1fr)_auto_76px] md:px-5"
      >
        {nodeId ? (
          <Robot nodeId={nodeId} />
        ) : (
          <MarkTile icon={<Wallet aria-hidden />} tone="payout" />
        )}
        <span className={cx(CODE, 'truncate')}>
          {nodeId
            ? sellerLabel(nodeId, context.accounts.get(nodeId) ?? null)
            : short(row.payTo)}
        </span>
        <Amount value={row.amount} money />
        <span
          className="text-right text-dim"
          title={context.format.zoned(row.at)}
        >
          {dateText(context.format, row.at)}
        </span>
      </Link>
    </li>
  );
}

export async function LatestPayouts() {
  const { network } = await requestNetwork();
  const [page, snapshot, { format }] = await Promise.all([
    getChainTxs(null, null, CHAIN_TXS.sumRows, network),
    getDiscovery(),
    requestTimeZone(),
  ]);
  if (page.error) return <Unavailable />;
  const context = txContext(snapshot, page.treasury, format);
  const payouts = page.transactions
    .map((tx) => txRow(tx, context.owners, context.treasury))
    .filter((row) => row.money)
    .slice(0, HOME.rows);
  if (!payouts.length)
    return (
      <EmptyPanel>
        {noPayoutsText(page.transactions, page.next !== null)}
      </EmptyPanel>
    );
  return (
    <ul data-surface="" className={cx(SURFACE.panel, 'grow py-2')}>
      {payouts.map((row) => (
        <Payout key={row.key} row={row} context={context} />
      ))}
    </ul>
  );
}
