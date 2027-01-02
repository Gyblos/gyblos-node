import { cache, Suspense } from 'react';

import { sellerOwners } from '../lib/chain-txs-shape';
import { DISPLAY, IDENTITY } from '../lib/constants';
import type { DiscoverySnapshot, OfferedModel, Seller } from '../lib/discovery';
import { count, type ZoneFormat } from '../lib/format';
import { modelKey, uptimeRatio } from '../lib/offers';
import { tablePager, type ExplorerQuery } from '../lib/paging';
import type { RangeDays } from '../lib/range';
import { readReceived, receivedFigure } from '../lib/received';
import { requestNetwork } from '../lib/request-network';
import { requestTimeZone } from '../lib/request-time-zone';
import { requestWindow } from '../lib/request-window';
import {
  emptySellersMessage,
  githubByNode,
  namesByNode,
  orderSellers,
  sellerHref,
  SELLERS_EMPTY,
  verifiedOnly,
} from '../lib/seller-identity';
import { modelRequestsFigure } from '../lib/seller-profile';
import { getSellerStats } from '../lib/seller-stats';
import { Flow } from './board/animated-number';
import { Sides } from './board/figure-strip';
import { CREDITS_DETAIL, WithCredits } from './credits-mark';
import { DataTable, type Column, type EntryRow } from './data-table';
import {
  CONTEXT_COLUMN,
  isFreeOffer,
  offerPrices,
  PRICE_COLUMNS,
  priceCells,
  priceItem,
} from './offer-cells';
import { pagedRows, Pager } from './pager';
import { Robot } from './robot';
import { SellerCell, sellerLabel } from './seller-cell';
import { dateText } from './transactions';
import { EmptyPanel, ModelName, NONE, UptimeMeter } from './ui';

interface Offer {
  seller: Seller;
  model: OfferedModel;
}

const COLUMNS: readonly Column[] = [
  { label: 'Seller' },
  { label: 'Model' },
  ...PRICE_COLUMNS,
  { ...CONTEXT_COLUMN, wide: true },
  { label: 'Requests', right: true },
  { label: 'Received', right: true },
  { label: 'Uptime, 7 days', right: true, sort: 'uptime' },
  { label: 'Since', right: true, sort: 'since', wide: true },
];
const WHOLE_RANGE = [{ day: 'range' }];

const weekUptime = (seller: Seller) =>
  uptimeRatio(seller, DISPLAY.weekWindow) ?? null;
const since = (seller: Seller) => seller.uptime?.firstSeenAt ?? null;

const SORTS = {
  context: ({ model }: Offer) => model.contextTokens,
  input: ({ model }: Offer) => BigInt(model.pricing.inputAtomicPerMtok),
  output: ({ model }: Offer) => BigInt(model.pricing.outputAtomicPerMtok),
  uptime: ({ seller }: Offer) => weekUptime(seller) ?? undefined,
  since: ({ seller }: Offer) => since(seller) ?? undefined,
};

const sellerStats = cache(async (nodeId: string, days: RangeDays) => {
  const [{ window }, { network }] = await Promise.all([
    requestWindow(days),
    requestNetwork(),
  ]);
  return getSellerStats(nodeId, window, WHOLE_RANGE, false, network);
});

async function ModelRequests({
  nodeId,
  model,
  days,
}: {
  nodeId: string;
  model: OfferedModel;
  days: RangeDays;
}) {
  return (
    <Sides
      value={modelRequestsFigure(await sellerStats(nodeId, days), model)}
    />
  );
}

async function SellerReceived({
  owner,
  several,
  days,
}: {
  owner: string | null;
  several: boolean;
  days: RangeDays;
}) {
  const figure = receivedFigure(await readReceived(days), owner);
  if (!figure) return NONE;
  return (
    <>
      <span className={Number(figure.value) ? 'text-money' : 'text-dim'}>
        <Flow figure={figure} />
      </span>
      {several ? (
        <span className="block text-xs leading-none text-dim">all models</span>
      ) : null}
    </>
  );
}

function offerRow({
  offer,
  first,
  snapshot,
  query,
  format,
  owner,
}: {
  offer: Offer;
  first: boolean;
  snapshot: DiscoverySnapshot;
  query: ExplorerQuery;
  format: ZoneFormat;
  owner: string | null;
}): EntryRow {
  const { seller, model } = offer;
  const { nodeId } = seller;
  const github = githubByNode(snapshot.network).get(nodeId) ?? null;
  const href = sellerHref(nodeId, query);
  return {
    key: nodeId + modelKey(model),
    href,
    cells: [
      <SellerCell
        key="seller"
        nodeId={nodeId}
        github={github}
        name={namesByNode(snapshot.network).get(nodeId) ?? null}
        online
        href={href}
      />,
      <WithCredits key="model" accepted={model.acceptsCredits} shorten>
        <ModelName {...model} days={query.days} models={snapshot.models} />
      </WithCredits>,
      ...priceCells(offerPrices(model)),
      count(model.contextTokens),
      <Suspense key="requests" fallback={null}>
        <ModelRequests nodeId={nodeId} model={model} days={query.days} />
      </Suspense>,
      first ? (
        <Suspense key="received" fallback={null}>
          <SellerReceived
            owner={owner}
            several={seller.models.length > 1}
            days={query.days}
          />
        </Suspense>
      ) : null,
      <UptimeMeter key="uptime" ratio={weekUptime(seller)} />,
      <span key="since" className="text-dim">
        {dateText(format, since(seller))}
      </span>,
    ],
    item: {
      mark: <Robot nodeId={nodeId} size={32} />,
      title: (
        <span className="font-mono text-xs">{sellerLabel(nodeId, github)}</span>
      ),
      detail: model.modelId + (model.acceptsCredits ? CREDITS_DETAIL : ''),
      ...priceItem(offerPrices(model)),
    },
  };
}

export async function SellerOffers({
  snapshot,
  query,
}: {
  snapshot: DiscoverySnapshot;
  query: ExplorerQuery;
}) {
  const { format } = await requestTimeZone();
  const known = !!snapshot.network && !snapshot.network.truncated;
  const ordered = orderSellers(snapshot.sellers, snapshot.generatedAt);
  const sellers = query.verified
    ? verifiedOnly(ordered, githubByNode(snapshot.network))
    : ordered;
  const offers = sellers
    .flatMap((seller) => seller.models.map((model) => ({ seller, model })))
    .filter(({ model }) => !query.free || isFreeOffer(model))
    .filter(({ model }) => !query.credits || model.acceptsCredits);
  const page = pagedRows(
    query,
    'sellers',
    offers,
    !query.verified || known,
    SORTS,
  );
  if (!offers.length)
    return (
      <EmptyPanel>
        {emptySellersMessage(sellers, query.verified, known) ??
          (query.credits ? SELLERS_EMPTY.noCredits : SELLERS_EMPTY.noFree)}
      </EmptyPanel>
    );
  const owners = sellerOwners(snapshot.sellers);
  const firstOf = new Map<string, number>();
  page.rows.forEach(({ seller }, index) => {
    if (!firstOf.has(seller.nodeId)) firstOf.set(seller.nodeId, index);
  });
  return (
    <>
      <DataTable
        label="Sellers online"
        columns={COLUMNS}
        sorting={{ query, table: 'sellers' }}
        rows={page.rows.map((offer, index) =>
          offerRow({
            offer,
            first: firstOf.get(offer.seller.nodeId) === index,
            snapshot,
            query,
            format,
            owner: owners.has(offer.seller.owner) ? offer.seller.owner : null,
          }),
        )}
      />
      <Pager label="Sellers online" view={tablePager(query, 'sellers', page)} />
    </>
  );
}

export const selectedFilter = (query: ExplorerQuery) =>
  IDENTITY.filters.find(
    (filter) =>
      (filter === 'verified' && query.verified) ||
      (filter === 'free' && query.free) ||
      (filter === 'credits' && query.credits),
  ) ?? IDENTITY.filters[0];
