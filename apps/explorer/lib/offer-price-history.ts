import {
  DISCOVERY_READ_LIMITS,
  PUBLIC_RECORD_LIMITS,
  V2_PRICING,
} from '@gyblos/protocol/constants';
import {
  controlArray,
  controlAtomic,
  controlHex,
  controlIdentifier,
  controlInteger,
} from '@gyblos/protocol/control-validation';

import { type ExplorerNetwork } from './config';
import { UNITS } from './constants';
import type { OfferedModel } from './discovery-shape';
import { fetchJson } from './fetch-json';
import { modelKey } from './offers';
import { requestNow } from './request-now';
import { flag, record, SourceShapeError } from './validate';

type Identity = Pick<OfferedModel, 'modelId' | 'variant' | 'quantization'>;
interface HistoryQuery {
  model?: Identity;
  nodeId?: string;
}
export interface OfferPricePoint {
  at: number;
  end: number;
  input: bigint;
  output: bigint;
}
export interface OfferPriceSeries extends Identity {
  key: string;
  nodeId: string;
  contextTokens: number;
  points: OfferPricePoint[];
}
export interface OfferPriceHistory {
  hasPeriods: boolean;
  series: OfferPriceSeries[];
  truncated: boolean;
  error: boolean;
  from: number;
  to: number;
}

function addOffer(
  series: Map<string, OfferPriceSeries>,
  raw: unknown,
  nodeId: string,
  at: number,
  end: number,
  network: ExplorerNetwork,
  selected?: Identity,
) {
  const offer = record(raw, 'offer');
  const pricing = record(offer.pricing, 'offer.pricing');
  if (
    pricing.unit !== V2_PRICING.unit ||
    pricing.network !== network.caip2 ||
    pricing.asset !== network.usdc
  )
    return;
  const modelId = controlIdentifier(offer.modelId);
  const variant =
    offer.variant === null ? null : controlIdentifier(offer.variant);
  const quantization =
    offer.quantization === null ? null : controlIdentifier(offer.quantization);
  if (
    selected &&
    (modelId !== selected.modelId ||
      variant !== selected.variant ||
      quantization !== selected.quantization)
  )
    return;
  const contextTokens = controlInteger(
    offer.contextTokens,
    1,
    PUBLIC_RECORD_LIMITS.maxContextTokens,
  );
  const key = JSON.stringify([
    nodeId,
    modelId,
    variant,
    quantization,
    contextTokens,
  ]);
  const group = series.get(key) ?? {
    key,
    nodeId,
    modelId,
    variant,
    quantization,
    contextTokens,
    points: [],
  };
  group.points.push({
    at,
    end,
    input: BigInt(controlAtomic(pricing.inputAtomicPerMtok)),
    output: BigInt(controlAtomic(pricing.outputAtomicPerMtok)),
  });
  series.set(key, group);
}

export async function getOfferPriceHistory(
  { model, nodeId }: HistoryQuery,
  network: ExplorerNetwork,
): Promise<OfferPriceHistory> {
  try {
    const field = nodeId === undefined ? 'model' : 'node';
    const value =
      nodeId === undefined
        ? controlIdentifier(model?.modelId)
        : controlHex(nodeId);
    const now = requestNow();
    const count = DISCOVERY_READ_LIMITS.maxOfferHistoryDays;
    const url = `${network.discoveryUrl}/offers/history?${field}=${encodeURIComponent(value)}&days=${count}`;
    const source = record(
      await fetchJson(url, 'offer history'),
      'offer history',
    );
    const from = controlInteger(source.from);
    const snapshot = controlInteger(source.generatedAt);
    if (
      source[field] !== value ||
      source.days !== count ||
      snapshot - from !== count * UNITS.msPerDay
    )
      throw new SourceShapeError('offer history window');
    const to = Math.min(now, snapshot);
    if (to < from) throw new SourceShapeError('offer history coverage');
    const periods = controlArray(
      source.periods,
      DISCOVERY_READ_LIMITS.maxOfferHistoryPeriods,
    );
    const series = new Map<string, OfferPriceSeries>();
    for (const raw of periods) {
      const period = record(raw, 'offer period');
      const seller = controlHex(period.nodeId);
      if (nodeId !== undefined && seller !== nodeId)
        throw new SourceShapeError('offer period node');
      const start = controlInteger(period.startedAt);
      const expires = controlInteger(period.expiresAt, start);
      const ended =
        period.endedAt === null
          ? expires
          : controlInteger(period.endedAt, start, expires);
      const at = Math.max(from, start);
      const end = Math.min(to, ended);
      if (at >= end) continue;
      for (const offer of controlArray(
        period.offers,
        PUBLIC_RECORD_LIMITS.maxModels,
      ))
        addOffer(series, offer, seller, at, end, network, model);
    }
    for (const group of series.values())
      group.points.sort((left, right) => left.at - right.at);
    return {
      hasPeriods: periods.length > 0,
      series: [...series.values()],
      truncated: flag(source.truncated, 'history.truncated'),
      error: false,
      from,
      to,
    };
  } catch {
    return {
      hasPeriods: false,
      series: [],
      truncated: false,
      error: true,
      from: 0,
      to: 0,
    };
  }
}

export function priceSince(
  history: {
    error: boolean;
    truncated: boolean;
    from: number;
    series: readonly (Identity & Pick<OfferPriceSeries, 'nodeId' | 'points'>)[];
  },
  nodeId: string,
  offer: Identity & Pick<OfferedModel, 'pricing'>,
): { at: number; exact: boolean } | null {
  if (history.error) return null;
  const key = modelKey(offer);
  const input = BigInt(offer.pricing.inputAtomicPerMtok);
  const output = BigInt(offer.pricing.outputAtomicPerMtok);
  const newestFirst = history.series
    .filter((item) => item.nodeId === nodeId && modelKey(item) === key)
    .flatMap((item) => item.points)
    .sort((left, right) => right.at - left.at);
  let at: number | undefined;
  for (const point of newestFirst) {
    if (point.input !== input || point.output !== output)
      return at === undefined ? null : { at, exact: true };
    if (at !== undefined && point.end < at) return { at, exact: true };
    at = point.at;
  }
  if (at === undefined) return null;
  return { at, exact: !history.truncated && at > history.from };
}
