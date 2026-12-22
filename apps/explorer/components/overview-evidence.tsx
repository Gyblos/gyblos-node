import Link from 'next/link';

import { getTransactionTable } from '../lib/chain-txs';
import { operationHref, txRow } from '../lib/chain-txs-shape';
import { PAGES, PAGING, PRICE_GROUPS } from '../lib/constants';
import type { OfferedModel } from '../lib/discovery';
import { getDiscovery } from '../lib/discovery-render';
import { count, pricePerMtok, type ZoneFormat } from '../lib/format';
import { modelKey } from '../lib/offers';
import { rangeOf, tablePager, type ExplorerQuery } from '../lib/paging';
import { requestNetwork } from '../lib/request-network';
import { requestTimeZone } from '../lib/request-time-zone';
import {
  emptySellersMessage,
  githubByNode,
  namesByNode,
  sellerHref,
  verifiedOnly,
} from '../lib/seller-identity';
import { OperationChip } from './channel-txs';
import { pagedRows, Pager } from './pager';
import { SellerCell } from './seller-cell';
import {
  Addr,
  ModelName,
  moneyCell,
  numberCell,
  prefixedColumn,
  SectionTitle,
  Table,
  td,
  timeCell,
  Unavailable,
} from './ui';

const OFFERS = 'Current offers';
const LATEST = 'Latest transactions';
const OFFERS_HEAD = [
  prefixedColumn('Model', 'model'),
  prefixedColumn('Seller', 'seller'),
  { label: 'Context', right: true, sort: 'context' },
  {
    label: 'Input',
    group: PRICE_GROUPS.offer,
    right: true,
    sort: 'input',
    ascendingFirst: true,
  },
  {
    label: 'Output',
    group: PRICE_GROUPS.offer,
    right: true,
    sort: 'output',
    ascendingFirst: true,
  },
];
const sortOffers = {
  context: ({ model }: { model: OfferedModel }) => model.contextTokens,
  input: ({ model }: { model: OfferedModel }) =>
    BigInt(model.pricing.inputAtomicPerMtok),
  output: ({ model }: { model: OfferedModel }) =>
    BigInt(model.pricing.outputAtomicPerMtok),
};
const LATEST_HEAD = [
  { label: 'Time' },
  prefixedColumn('Type', 'operation'),
  { label: 'Amount', right: true },
  { label: 'Transaction' },
];

function OfferTerms({ model }: { model: OfferedModel }) {
  return (
    <>
      <td className={numberCell}>{count(model.contextTokens)}</td>
      <td className={moneyCell}>
        {pricePerMtok(model.pricing.inputAtomicPerMtok)}
      </td>
      <td className={moneyCell}>
        {pricePerMtok(model.pricing.outputAtomicPerMtok)}
      </td>
    </>
  );
}

export async function OverviewOffers({ query }: { query: ExplorerQuery }) {
  const snapshot = await getDiscovery();
  const { format } = await requestTimeZone();
  if (snapshot.error)
    return <Unavailable title={OFFERS} anchors={[PAGING.anchors.sellers]} />;
  const accounts = githubByNode(snapshot.network);
  const names = namesByNode(snapshot.network);
  const catalog = snapshot.models;
  const sellers = query.verified
    ? verifiedOnly(snapshot.sellers, accounts)
    : snapshot.sellers;
  const rows = sellers.flatMap((seller) =>
    seller.models.map((model) => ({ seller, model })),
  );
  const models = new Set(rows.map(({ model }) => modelKey(model))).size;
  const known = !!snapshot.network && !snapshot.network.truncated;
  const page = pagedRows(
    query,
    'sellers',
    rows,
    !query.verified || known,
    sortOffers,
  );
  const days = rangeOf(query, 'overview');
  return (
    <section>
      <SectionTitle
        id={PAGING.anchors.sellers}
        title={OFFERS}
        all={{ href: PAGES.models, label: 'All models' }}
      />
      <p className="text-sm text-muted">
        {count(models)} {models === 1 ? 'model' : 'models'} ·{' '}
        {count(sellers.length)} {query.verified ? 'verified ' : ''}
        {sellers.length === 1 ? 'seller' : 'sellers'} online · Updated{' '}
        {format.zoned(snapshot.datedAt ?? snapshot.generatedAt)}
      </p>
      <Table
        head={OFFERS_HEAD}
        empty={
          rows.length
            ? null
            : (emptySellersMessage(sellers, query.verified, known) ??
              'No current offers.')
        }
        sorting={{ query, table: 'sellers' }}
        footer={
          <Pager label={OFFERS} view={tablePager(query, 'sellers', page)} />
        }
      >
        {page.rows.map(({ seller, model }) => (
          <tr
            key={seller.nodeId + modelKey(model)}
            className="border-t border-line"
          >
            <td className={td}>
              <ModelName {...model} days={days} models={catalog} />
            </td>
            <td className={td}>
              <SellerCell
                nodeId={seller.nodeId}
                github={accounts.get(seller.nodeId) ?? null}
                name={names.get(seller.nodeId)}
                href={sellerHref(seller.nodeId, { ...query, days })}
              >
                <Addr value={seller.owner} />
              </SellerCell>
            </td>
            <OfferTerms model={model} />
          </tr>
        ))}
      </Table>
    </section>
  );
}

export async function OverviewOperations({ query }: { query: ExplorerQuery }) {
  const { network } = await requestNetwork();
  const [page, { format }] = await Promise.all([
    getTransactionTable(query, null, network),
    requestTimeZone(),
  ]);
  if (page.error)
    return (
      <Unavailable title={LATEST} anchors={[PAGING.anchors.transactions]} />
    );
  return (
    <section>
      <SectionTitle
        id={PAGING.anchors.transactions}
        title={LATEST}
        meta="Newest first"
        all={{
          href: PAGES.transactions,
          label: page.total
            ? `All ${count(page.total)} transactions`
            : 'All transactions',
        }}
      />
      <Table
        head={LATEST_HEAD}
        empty={page.transactions.length ? null : 'No channel transactions.'}
        footer={<Pager label={LATEST} view={page.pager} />}
      >
        {page.transactions.map((tx) => {
          const row = txRow(tx, new Map(), page.treasury);
          return (
            <tr key={row.key} className="border-t border-line">
              <td className={timeCell} title={format.zoned(row.at)}>
                {format.minute(row.at)}
              </td>
              <td className={td}>
                <OperationChip kind={row.kind} />
                {row.detail.map((note) => (
                  <div key={note} className="mt-1 text-xs text-dim">
                    {note}
                  </div>
                ))}
              </td>
              <td className={row.muted ? numberCell : moneyCell}>
                {row.amount}
              </td>
              <td className={td}>
                <Link
                  className="font-mono underline decoration-line underline-offset-2 hover:decoration-current"
                  href={operationHref(tx)}
                  title={tx.signature}
                >
                  {row.signature}
                </Link>
              </td>
            </tr>
          );
        })}
      </Table>
    </section>
  );
}
