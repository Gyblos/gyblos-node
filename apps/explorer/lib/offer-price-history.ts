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

import { NETWORKS, type ExplorerNetwork } from './config';
import { ALL_TIME, UNITS } from './constants';
import type { OfferedModel } from './discovery-shape';
import { fetchJson } from './fetch-json';
import type { RangeDays } from './range';
import { requestNow } from './request-now';
import { flag, record, SourceShapeError } from './validate';

type Identity = Pick<OfferedModel, 'modelId' | 'variant' | 'quantization'>;
interface HistoryQuery {
  model?: Identity;
  nodeId?: string;
  days: RangeDays;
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

function historyWindow(
  days: RangeDays,
  now: number,
  retainedFrom: number,
  snapshot: number,
) {
  const from =
    days === ALL_TIME
      ? retainedFrom
      : Math.max(retainedFrom, now - days * UNITS.msPerDay);
  const to = Math.min(now, snapshot);
  if (to < from) throw new SourceShapeError('offer history coverage');
  return { from, to };
}

export async function getOfferPriceHistory(
  { model, nodeId, days }: HistoryQuery,
  network: ExplorerNetwork = NETWORKS.devnet,
): Promise<OfferPriceHistory> {
  try {
    const field = nodeId === undefined ? 'model' : 'node';
    const value =
      nodeId === undefined
        ? controlIdentifier(model?.modelId)
        : controlHex(nodeId);
    const now = requestNow();
    const count =
      days === ALL_TIME ? DISCOVERY_READ_LIMITS.maxOfferHistoryDays : days;
    const url = `${network.discoveryUrl}/offers/history?${field}=${encodeURIComponent(value)}&days=${count}`;
    const source = record(
      await fetchJson(url, 'offer history'),
      'offer history',
    );
    const retainedFrom = controlInteger(source.from);
    const snapshot = controlInteger(source.generatedAt);
    if (
      source[field] !== value ||
      source.days !== count ||
      snapshot - retainedFrom !== count * UNITS.msPerDay
    )
      throw new SourceShapeError('offer history window');
    const { from, to } = historyWindow(days, now, retainedFrom, snapshot);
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
