import type { ModelStat } from '../lib/collector-shape';
import { DETAIL, DISPLAY, PRICE_UNIT, WHOLE_DAYS_NOTE } from '../lib/constants';
import type { DiscoverySnapshot, OfferedModel, Seller } from '../lib/discovery';
import { count } from '../lib/format';
import { modelRequestPoints } from '../lib/model-page';
import { modelFigures, modelPrices, servedSide } from '../lib/model-table';
import { priceSince, type OfferPriceHistory } from '../lib/offer-price-history';
import { modelHref, modelKey, modelOffers, uptimeRatio } from '../lib/offers';
import type { ExplorerQuery } from '../lib/paging';
import { requestNetwork } from '../lib/request-network';
import { requestTimeZone } from '../lib/request-time-zone';
import { requestWindow } from '../lib/request-window';
import { githubByNode, namesByNode, sellerHref } from '../lib/seller-identity';
import { getSellerStats } from '../lib/seller-stats';
import { readPeriod, requestsMeasured } from './activity-report';
import { FigureStrip, Sides } from './board/figure-strip';
import { TextLink } from './board/text-link';
import { CostCalculator } from './cost-calculator';
import { DataTable } from './data-table';
import { FirstTokenCard, RequestsCard } from './detail-charts';
import {
  FirstTokenIcon,
  InputIcon,
  OutputIcon,
  RequestsIcon,
  SpeedIcon,
  SuccessIcon,
} from './icons';
import {
  CONTEXT_COLUMN,
  isFreeOffer,
  offerPrices,
  plainColumns,
  PRICE_COLUMNS,
  priceCells,
  priceItem,
} from './offer-cells';
import { Robot } from './robot';
import { SellerCell, sellerLabel } from './seller-cell';
import { PriceSince } from './transactions';
import {
  EmptyPanel,
  PAIR,
  Price,
  Section,
  Unavailable,
  UptimeMeter,
  uptimeText,
} from './ui';

export interface ModelOffer {
  seller: Seller;
  offer: OfferedModel;
}

const weekUptime = (seller: Seller) =>
  uptimeRatio(seller, DISPLAY.weekWindow) ?? null;

async function readRequestPoints(
  stat: ModelStat | undefined,
  offers: readonly ModelOffer[],
  query: ExplorerQuery,
) {
  if (!stat || !offers.length || offers.length > DETAIL.sellerReads)
    return null;
  const [range, period, { network }] = await Promise.all([
    requestWindow(query.days),
    readPeriod(query.days),
    requestNetwork(),
  ]);
  const sellers = await Promise.all(
    offers.map(({ seller }) =>
      getSellerStats(seller.nodeId, range.window, range.slots, true, network),
    ),
  );
  const points = modelRequestPoints(range.slots, stat, sellers);
  return (
    points && {
      unit: period.window.unit,
      points: points.slice(-period.slots.length),
    }
  );
}

export async function ModelUsage({
  stat,
  known,
  offers,
  query,
}: {
  stat: ModelStat | undefined;
  known: boolean;
  offers: readonly ModelOffer[];
  query: ExplorerQuery;
}) {
  const figures = modelFigures({
    paid: servedSide(stat?.paid ?? null),
    free: servedSide(stat?.free ?? null),
  });
  const now = modelOffers(offers.map(({ offer }) => offer));
  const prices = modelPrices(now);
  const paid = offers
    .filter(({ offer }) => !isFreeOffer(offer))
    .map(({ offer }) => offerPrices(offer));
  const [requests, measured] = await Promise.all([
    readRequestPoints(stat, offers, query),
    requestsMeasured(query.days),
  ]);
  const none = { single: { value: 0, kind: 'count' as const } };
  return (
    <>
      <FigureStrip
        items={[
          {
            icon: InputIcon,
            label: 'Input /1M',
            value: <Price value={prices.input} from={prices.above.input} />,
          },
          {
            icon: OutputIcon,
            label: 'Output /1M',
            value: <Price value={prices.output} from={prices.above.output} />,
          },
          {
            icon: RequestsIcon,
            label: 'Requests',
            value: (
              <Sides
                value={figures.requests ?? (known && measured ? none : null)}
              />
            ),
          },
          {
            icon: SuccessIcon,
            label: 'Success',
            value: <Sides value={figures.success} />,
          },
          {
            icon: FirstTokenIcon,
            label: 'First token',
            value: <Sides value={figures.firstToken} />,
          },
          {
            icon: SpeedIcon,
            label: 'Tokens/s',
            value: <Sides value={figures.speed} />,
          },
        ]}
      />
      {paid.length ? (
        <CostCalculator prices={paid} free={Boolean(now?.free)} />
      ) : null}
      {known ? (
        <div className={`mt-3 lg:mt-4 ${requests ? PAIR : ''}`}>
          {requests ? <RequestsCard {...requests} /> : null}
          <FirstTokenCard
            paid={stat?.paid?.sellerLatency.firstToken ?? null}
            free={stat?.free?.sellerLatency.firstToken ?? null}
          />
        </div>
      ) : (
        <div className="mt-3 lg:mt-4">
          <Unavailable />
        </div>
      )}
    </>
  );
}

const COLUMNS = [
  { label: 'Seller' },
  ...plainColumns([...PRICE_COLUMNS, CONTEXT_COLUMN]),
  { label: 'Same price since', right: true },
  { label: 'Uptime, 7 days', right: true },
];

export async function ModelSellers({
  offers,
  snapshot,
  history,
  asked,
  query,
}: {
  offers: readonly ModelOffer[];
  snapshot: DiscoverySnapshot;
  history: OfferPriceHistory;
  asked: number;
  query: ExplorerQuery;
}) {
  const { format } = await requestTimeZone();
  const accounts = githubByNode(snapshot.network);
  const names = namesByNode(snapshot.network);
  return (
    <Section title="Sellers" note={PRICE_UNIT}>
      {snapshot.error ? (
        <Unavailable />
      ) : offers.length ? (
        <DataTable
          label="Sellers"
          columns={COLUMNS}
          rows={offers.map(({ seller, offer }) => {
            const { nodeId } = seller;
            const github = accounts.get(nodeId) ?? null;
            const href = sellerHref(nodeId, query);
            const uptime = weekUptime(seller);
            const prices = offerPrices(offer);
            return {
              key: nodeId + modelKey(offer),
              href,
              cells: [
                <SellerCell
                  key="seller"
                  nodeId={nodeId}
                  github={github}
                  name={names.get(nodeId) ?? null}
                  online
                  href={href}
                />,
                ...priceCells(prices),
                count(offer.contextTokens),
                <PriceSince
                  key="since"
                  since={priceSince(history, nodeId, offer)}
                  format={format}
                />,
                <UptimeMeter key="uptime" ratio={uptime} />,
              ],
              item: {
                mark: <Robot nodeId={nodeId} size={32} />,
                title: (
                  <span className="font-mono text-xs">
                    {sellerLabel(nodeId, github)}
                  </span>
                ),
                detail:
                  uptime === null
                    ? 'Uptime unknown'
                    : `${uptimeText(uptime)} uptime, 7 days`,
                ...priceItem(prices),
              },
            };
          })}
        />
      ) : (
        <EmptyPanel>
          No seller offers this model now.
          {asked
            ? ` Buyers asked for it ${count(asked)} ${asked === 1 ? 'time' : 'times'} in this range (${WHOLE_DAYS_NOTE}).`
            : ''}
        </EmptyPanel>
      )}
    </Section>
  );
}

export function OtherVersions({
  versions,
  query,
}: {
  versions: readonly Pick<
    OfferedModel,
    'modelId' | 'variant' | 'quantization'
  >[];
  query: ExplorerQuery;
}) {
  if (!versions.length) return null;
  return (
    <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-dim">
      Other versions
      {versions.map((version) => (
        <TextLink
          key={modelKey(version)}
          href={modelHref(version, query.days)}
          className="text-muted"
        >
          {[version.variant, version.quantization].filter(Boolean).join(' ') ||
            version.modelId}
        </TextLink>
      ))}
    </p>
  );
}
