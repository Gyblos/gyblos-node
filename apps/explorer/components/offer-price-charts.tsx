'use client';

import { useMemo, useState } from 'react';

import { PRICE_GROUPS } from '../lib/constants';
import { count, short, usdcDecimal, zoneFormat } from '../lib/format';
import type { CatalogModels } from '../lib/model-catalog';
import type { GithubAccount } from '../lib/network-status';
import type { getOfferPriceHistory } from '../lib/offer-price-history';
import { offerPricePoints } from '../lib/offer-price-points';
import { BarChartCard } from './board/bar-chart-card';
import { Select } from './board/select';
import { SellerCell } from './seller-cell';
import { ModelName } from './ui';

export interface SellerIdentity {
  name: string | null;
  github: GithubAccount | null;
}

type Series = Awaited<
  ReturnType<typeof getOfferPriceHistory>
>['series'][number];

export function OfferPriceCharts({
  series,
  bySeller,
  models,
  sellers = {},
  zone,
}: {
  series: Series[];
  bySeller: boolean;
  zone: string;
  models?: CatalogModels;
  sellers?: Readonly<Record<string, SellerIdentity>>;
}) {
  const [key, setKey] = useState('');
  const format = useMemo(() => zoneFormat(zone), [zone]);
  const selected = series.find((item) => item.key === key) ?? series[0];
  const latest = selected?.points.at(-1);
  if (!selected || !latest) return null;
  const options = series.map((item) => ({
    id: item.key,
    label: [
      bySeller
        ? short(item.nodeId)
        : [item.modelId, item.variant, item.quantization]
            .filter(Boolean)
            .join(' '),
      count(item.contextTokens) + ' ctx',
    ].join(' · '),
  }));
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {bySeller ? (
          <SellerCell
            nodeId={selected.nodeId}
            name={sellers[selected.nodeId]?.name ?? null}
            github={sellers[selected.nodeId]?.github ?? null}
          />
        ) : (
          <ModelName
            modelId={selected.modelId}
            variant={selected.variant}
            quantization={selected.quantization}
            models={models}
          />
        )}
        {options.length > 1 ? (
          <Select
            size="sm"
            label={bySeller ? 'Seller and context' : 'Model and context'}
            options={options}
            selected={selected.key}
            onChange={setKey}
          />
        ) : (
          <span className="text-xs text-muted">
            {count(selected.contextTokens)} context tokens
          </span>
        )}
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {(['input', 'output'] as const).map((side) => (
          <BarChartCard
            key={selected.key + side}
            title={
              (side === 'input' ? 'Input' : 'Output') +
              ` · ${PRICE_GROUPS.offer}`
            }
            kind="price"
            countAxis={false}
            total={usdcDecimal(latest[side])}
            summary={`Latest quoted rate · ${selected.points.length} offer ${selected.points.length === 1 ? 'period' : 'periods'}`}
            points={offerPricePoints(selected.points, side, format)}
          />
        ))}
      </div>
    </>
  );
}
