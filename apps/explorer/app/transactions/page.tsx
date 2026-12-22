import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { Flow } from '../../components/board/animated-number';
import { PageFrame } from '../../components/page-frame';
import { RangeControl } from '../../components/range-control';
import { TransactionList, txContext } from '../../components/transactions';
import { TypeControl } from '../../components/type-control';
import { getTransactionTable } from '../../lib/chain-txs';
import { ALL_TIME, PAGES, PAGING } from '../../lib/constants';
import { getDiscovery } from '../../lib/discovery-render';
import { countFigure } from '../../lib/figures';
import { pageMetadata } from '../../lib/page-meta';
import { canonicalPageHref, readQuery } from '../../lib/paging';
import { requestNetwork } from '../../lib/request-network';
import { requestTimeZone } from '../../lib/request-time-zone';
import { requestWindow } from '../../lib/request-window';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = pageMetadata(
  'Transactions',
  PAGES.transactions,
  'Every Gyblos payment channel transaction on the chosen Solana network, newest first: deposits, settlements, payouts with their split, and refunds.',
);

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const canonical = canonicalPageHref(params, PAGES.transactions);
  if (canonical) redirect(canonical);
  const query = readQuery(params, PAGES.transactions);
  const [{ network }, { window }] = await Promise.all([
    requestNetwork(),
    requestWindow(query.days),
  ]);
  const [table, snapshot, { format }] = await Promise.all([
    getTransactionTable(
      query,
      {
        kind: query.type ?? null,
        start: query.days === ALL_TIME ? null : window.start,
      },
      network,
    ),
    getDiscovery(),
    requestTimeZone(),
  ]);
  return (
    <PageFrame
      title="Transactions"
      note={
        table.total === null ? null : <Flow figure={countFigure(table.total)} />
      }
      actions={
        <>
          <TypeControl selected={query.type ?? null} />
          <RangeControl days={query.days} />
        </>
      }
    >
      <div id={PAGING.anchors.transactions} className="scroll-mt-4">
        <TransactionList
          table={table}
          context={txContext(snapshot, table.treasury, format, query)}
        />
      </div>
    </PageFrame>
  );
}
