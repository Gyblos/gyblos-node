import { getTransactionTable } from '../lib/chain-txs';
import { sidePoints } from '../lib/chart-points';
import { addressHref, gistUrl } from '../lib/config';
import { DETAIL, PAGES, PRICE_UNIT, UNAVAILABLE } from '../lib/constants';
import type { DiscoverySnapshot } from '../lib/discovery';
import {
  latencyFigure,
  rateFigure,
  requestsFigure,
  sidesFigure,
  speedFigure,
} from '../lib/figures';
import { count, type ZoneFormat } from '../lib/format';
import { sumLatency } from '../lib/latency';
import { modelView } from '../lib/model-catalog';
import { priceSince, type OfferPriceHistory } from '../lib/offer-price-history';
import { modelHref, modelKey } from '../lib/offers';
import { readQuery, type ExplorerQuery } from '../lib/paging';
import type { RangeDays } from '../lib/range';
import { readReceived, receivedFigure } from '../lib/received';
import { requestNetwork } from '../lib/request-network';
import { requestTimeZone } from '../lib/request-time-zone';
import { requestWindow } from '../lib/request-window';
import {
  sellerSpeed,
  sellerTotals,
  type SellerProfile,
} from '../lib/seller-profile';
import { getSellerStats } from '../lib/seller-stats';
import { requestsKnown } from '../lib/usage';
import { readPeriod } from './activity-report';
import { Flow } from './board/animated-number';
import { FigureStrip, Sides } from './board/figure-strip';
import { DataTable } from './data-table';
import { FirstTokenCard, RequestsCard } from './detail-charts';
import {
  AddressIcon,
  DateIcon,
  FirstTokenIcon,
  GithubIcon,
  NameIcon,
  NodeIdIcon,
  ReceivedIcon,
  RequestsIcon,
  SpeedIcon,
  SuccessIcon,
  UptimeIcon,
} from './icons';
import { ModelLogo } from './model-logo';
import {
  CONTEXT_COLUMN,
  contextText,
  offerPrices,
  plainColumns,
  PRICE_COLUMNS,
  priceCells,
  priceItem,
} from './offer-cells';
import { payoutsRead } from './payouts-read';
import { PriceSince, txColumns, txContext, txRows } from './transactions';
import {
  EmptyPanel,
  FactList,
  LongCode,
  ModelName,
  NONE,
  PAIR,
  Section,
  Unavailable,
  uptimeText,
} from './ui';

const readSeller = async (nodeId: string, days: RangeDays) => {
  const [range, period, { network }] = await Promise.all([
    requestWindow(days),
    readPeriod(days),
    requestNetwork(),
  ]);
  const stats = await getSellerStats(
    nodeId,
    range.window,
    range.slots,
    true,
    network,
  );
  return { period, stats };
};

async function Received({
  owner,
  days,
}: {
  owner: string | null;
  days: RangeDays;
}) {
  const received = owner ? await readReceived(days, owner) : null;
  return (
    <span className="text-money">
      <Flow figure={received && receivedFigure(received, owner)} />
    </span>
  );
}

export async function SellerUsage({
  profile,
  query,
}: {
  profile: SellerProfile;
  query: ExplorerQuery;
}) {
  const { period, stats } = await readSeller(profile.nodeId, query.days);
  const { paid, free, active } = sellerTotals(stats.days);
  const figure = <Value,>(
    read: (side: typeof paid, name: 'paid' | 'free') => Value,
  ) => ({ paid: read(paid, 'paid'), free: read(free, 'free') });
  const success = figure((side) => rateFigure(side.successRate));
  const first = figure((side) => latencyFigure(side.firstToken));
  const speed = figure((_side, name) =>
    speedFigure(sellerSpeed(stats.models, name)),
  );
  const latency = (name: 'paid' | 'free') =>
    sumLatency(active.map((row) => row[name]?.sellerLatency.firstToken));
  return (
    <>
      <FigureStrip
        items={[
          {
            icon: ReceivedIcon,
            label: 'Received',
            value: (
              <Received
                owner={profile.ownerShared ? null : profile.owner}
                days={query.days}
              />
            ),
          },
          {
            icon: RequestsIcon,
            label: 'Requests',
            value: (
              <Sides
                value={requestsFigure(
                  paid.requests,
                  free.requests,
                  requestsKnown(stats.days),
                )}
              />
            ),
          },
          {
            icon: SuccessIcon,
            label: 'Success',
            value: <Sides value={sidesFigure(success.paid, success.free)} />,
          },
          {
            icon: FirstTokenIcon,
            label: 'First token',
            value: <Sides value={sidesFigure(first.paid, first.free)} />,
          },
          {
            icon: SpeedIcon,
            label: 'Tokens/s',
            value: <Sides value={sidesFigure(speed.paid, speed.free)} />,
          },
          {
            icon: UptimeIcon,
            label: 'Uptime, 7 days',
            value:
              profile.weekUptime === null
                ? NONE
                : uptimeText(profile.weekUptime),
          },
        ]}
      />
      <div className={`mt-3 lg:mt-4 ${PAIR}`}>
        <RequestsCard
          unit={period.window.unit}
          points={sidePoints(
            period.slots,
            stats.error ? null : stats.days.slice(-period.slots.length),
            (side) => side.requests.headline,
          )}
          {...(stats.error ? { empty: UNAVAILABLE } : {})}
        />
        <FirstTokenCard paid={latency('paid')} free={latency('free')} />
      </div>
    </>
  );
}

const OFFER_COLUMNS = [
  { label: 'Model' },
  ...plainColumns([...PRICE_COLUMNS, CONTEXT_COLUMN]),
  { label: 'Same price since', right: true },
];

export async function SellerOffersSection({
  profile,
  snapshot,
  history,
  query,
}: {
  profile: SellerProfile;
  snapshot: DiscoverySnapshot;
  history: OfferPriceHistory;
  query: ExplorerQuery;
}) {
  const { format } = await requestTimeZone();
  return (
    <Section title="Offers" note={PRICE_UNIT}>
      {snapshot.error ? (
        <Unavailable />
      ) : profile.offers.length ? (
        <DataTable
          label="Offers"
          columns={OFFER_COLUMNS}
          rows={profile.offers.map((offer) => {
            const { modelId, variant, quantization } = offer;
            const prices = offerPrices(offer);
            return {
              key: modelKey(offer),
              href: modelHref(offer, query.days),
              cells: [
                <ModelName
                  key="model"
                  {...{ modelId, variant, quantization }}
                  days={query.days}
                  models={snapshot.models}
                />,
                ...priceCells(prices),
                count(offer.contextTokens),
                <PriceSince
                  key="since"
                  since={priceSince(history, profile.nodeId, offer)}
                  format={format}
                />,
              ],
              item: {
                mark: (
                  <ModelLogo
                    modelId={modelId}
                    view={modelView(snapshot.models, modelId)}
                    size="md"
                  />
                ),
                title: [modelId, variant, quantization]
                  .filter(Boolean)
                  .join(' '),
                detail: contextText(offer.contextTokens),
                ...priceItem(prices),
              },
            };
          })}
        />
      ) : (
        <EmptyPanel>No offers right now.</EmptyPanel>
      )}
    </Section>
  );
}

export async function SellerPayments({
  owner,
  snapshot,
  days,
}: {
  owner: string | null;
  snapshot: DiscoverySnapshot;
  days: RangeDays;
}) {
  if (snapshot.error)
    return (
      <Section title="Payments">
        <Unavailable />
      </Section>
    );
  if (!owner)
    return (
      <Section title="Payments">
        <EmptyPanel>
          Payments show only while the seller is online and publishes its owner
          address.
        </EmptyPanel>
      </Section>
    );
  const { network } = await requestNetwork();
  const [page, { format }, { chain }] = await Promise.all([
    getTransactionTable(
      readQuery({}, PAGES.transactions),
      { recipient: owner },
      network,
    ),
    requestTimeZone(),
    readPeriod(days),
  ]);
  const shown = page.transactions.slice(0, DETAIL.payments);
  const { total } = page;
  const part =
    total !== null && total > shown.length
      ? `${count(shown.length)} of ${count(total)}`
      : null;
  const readTo = page.error ? null : await payoutsRead(chain);
  return (
    <Section
      title="Payments"
      note={
        part && readTo ? (
          <>
            <span className="mr-2.5 max-md:hidden">{part}</span> {readTo}
          </>
        ) : (
          (part ?? readTo)
        )
      }
      more={{ href: addressHref(owner), label: 'All payments' }}
    >
      {page.error ? (
        <Unavailable />
      ) : shown.length ? (
        <DataTable
          label="Payments"
          columns={txColumns(false)}
          rows={txRows(
            shown,
            txContext(snapshot, page.treasury, format),
            false,
          )}
        />
      ) : (
        <EmptyPanel>No transactions yet.</EmptyPanel>
      )}
    </Section>
  );
}

export function SellerRecord({
  profile,
  format,
}: {
  profile: SellerProfile;
  format: ZoneFormat;
}) {
  const { nodeId, owner, firstSeenAt, lastSeenAt, name } = profile;
  return (
    <Section title="Record">
      <FactList
        rows={[
          ...(name
            ? [
                {
                  icon: NameIcon,
                  label: 'Name',
                  value: <bdi className="break-words">{name}</bdi>,
                },
              ]
            : []),
          {
            icon: NodeIdIcon,
            label: 'Node ID',
            value: <LongCode value={nodeId} label="node ID" />,
          },
          {
            icon: AddressIcon,
            label: 'Owner address',
            value: owner ? (
              <>
                <LongCode
                  value={owner}
                  label="owner address"
                  href={addressHref(owner)}
                />
                {profile.ownerShared ? (
                  <span className="block text-xs text-dim">
                    Another seller publishes this address, so its payments may
                    belong to either.
                  </span>
                ) : null}
              </>
            ) : (
              NONE
            ),
          },
          {
            icon: DateIcon,
            label: 'First seen',
            value: firstSeenAt ? format.zoned(firstSeenAt) : NONE,
          },
          ...(profile.status === 'online' || !lastSeenAt
            ? []
            : [
                {
                  icon: DateIcon,
                  label: 'Last seen',
                  value: format.zoned(lastSeenAt),
                },
              ]),
          ...(profile.github
            ? [
                {
                  icon: GithubIcon,
                  label: 'GitHub',
                  value: (
                    <a
                      href={gistUrl(profile.github)}
                      className="underline-offset-3 hover:underline"
                    >
                      @{profile.github.account}
                    </a>
                  ),
                },
              ]
            : []),
        ]}
      />
    </Section>
  );
}
