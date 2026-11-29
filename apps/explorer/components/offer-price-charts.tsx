'use client';

import { useMemo, useState } from 'react';

import {
  count,
  short,
  usdcDecimal,
  zoneFormat,
  type ZoneFormat,
} from '../lib/format';
import type { CatalogModels } from '../lib/model-catalog';
import type { GithubAccount } from '../lib/network-status';
import type { getOfferPriceHistory } from '../lib/offer-price-history';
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

function pricePoints(
  points: Series['points'],
  side: 'input' | 'output',
  format: ZoneFormat,
) {
  return points.map((point) => {
    const [band, tick] = format.minute(point.at).split(' ');
    return {
      day: new Date(point.at).toISOString(),
      label: format.minute(point.at),
      band,
      tick,
      amount: usdcDecimal(point[side]),
      value: Number(point[side]),
      detail: 'Through ' + format.minute(point.end),
    };
  });
}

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
          <ModelName {...selected} models={models} />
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
              (side === 'input' ? 'Input' : 'Output') + ' · USDC / 1M tokens'
            }
            kind="usdc"
            countAxis={false}
            total={usdcDecimal(latest[side])}
            summary={`Latest quoted rate · ${selected.points.length} offer ${selected.points.length === 1 ? 'period' : 'periods'}`}
            points={pricePoints(selected.points, side, format)}
          />
        ))}
      </div>
    </>
  );
}
