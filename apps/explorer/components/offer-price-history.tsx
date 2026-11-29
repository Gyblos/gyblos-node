import type { ReactNode } from 'react';

import { pickModels, type CatalogModels } from '../lib/model-catalog';
import type { getOfferPriceHistory } from '../lib/offer-price-history';
import { requestTimeZone } from '../lib/request-time-zone';
import { OfferPriceCharts, type SellerIdentity } from './offer-price-charts';
import { SectionTitle, Unavailable } from './ui';

type History = Awaited<ReturnType<typeof getOfferPriceHistory>>;

export async function OfferPriceHistory({
  history,
  bySeller = false,
  models,
  sellers,
  overview,
}: {
  history: History;
  bySeller?: boolean;
  models?: CatalogModels;
  sellers?: Readonly<Record<string, SellerIdentity>>;
  overview?: ReactNode;
}) {
  const title = 'Published offer prices';
  const { format } = await requestTimeZone();
  if (history.error)
    return <Unavailable title={title} anchors={['price-history']} />;
  return (
    <section id="price-history">
      <SectionTitle
        title={title}
        meta={`${format.minute(history.from)} – ${format.minute(history.to)}`}
      />
      {overview}
      {history.series.length ? (
        <OfferPriceCharts
          series={history.series}
          bySeller={bySeller}
          zone={format.zone}
          sellers={sellers}
          models={
            models &&
            pickModels(
              models,
              history.series.map((series) => series.modelId),
            )
          }
        />
      ) : (
        <p className="text-sm text-muted">
          No indexed USDC offers in this period.
        </p>
      )}
      {history.truncated && (
        <p className="mt-2 text-xs text-muted">
          The index returned a partial history for this window.
        </p>
      )}
    </section>
  );
}
