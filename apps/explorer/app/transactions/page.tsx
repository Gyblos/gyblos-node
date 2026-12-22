import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { DataTable } from '../../components/data-table';
import { PageFrame } from '../../components/page-frame';
import { Pager } from '../../components/pager';
import { txColumns, txContext, txRows } from '../../components/transactions';
import { EmptyPanel, Unavailable } from '../../components/ui';
import { getTransactionTable } from '../../lib/chain-txs';
import { PAGES, PAGING } from '../../lib/constants';
import { getDiscovery } from '../../lib/discovery-render';
import { count } from '../../lib/format';
import { pageMetadata } from '../../lib/page-meta';
import { canonicalPageHref, readQuery } from '../../lib/paging';
import { requestNetwork } from '../../lib/request-network';
import { requestTimeZone } from '../../lib/request-time-zone';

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
  const { network } = await requestNetwork();
  const [table, snapshot, { format }] = await Promise.all([
    getTransactionTable(query, null, network),
    getDiscovery(),
    requestTimeZone(),
  ]);
  return (
    <PageFrame
      title="Transactions"
      note={table.total === null ? null : count(table.total)}
    >
      <div id={PAGING.anchors.transactions} className="scroll-mt-4">
        {table.error ? (
          <Unavailable />
        ) : table.transactions.length ? (
          <>
            <DataTable
              label="Transactions"
              columns={txColumns(true)}
              rows={txRows(
                table.transactions,
                txContext(snapshot, table.treasury, format, query),
              )}
            />
            <Pager label="Transactions" view={table.pager} />
          </>
        ) : (
          <EmptyPanel>
            {query.before ? 'No older transactions.' : 'No transactions yet.'}
          </EmptyPanel>
        )}
      </div>
    </PageFrame>
  );
}
