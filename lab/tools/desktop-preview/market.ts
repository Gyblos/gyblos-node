// Preview-only market helpers: the fee label, the median reference and the closest free model.
import { PROTOCOL_FEE } from '@gyblos/config/network';

import { PREVIEW } from './constants';

// Listed prices already include the protocol fee (seller net price, rounded up).
export const feeLabel = `incl. ${PROTOCOL_FEE.bps / PREVIEW.percentScale}% fee`;

const scale = PREVIEW.priceScale;

export function marketMedian(prices: readonly number[]) {
  if (prices.length < PREVIEW.medianMinOffers) return null;
  const sorted = [...prices].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0
      ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
      : (sorted[middle] ?? 0);
  return Math.round(median * scale) / scale;
}

// Option B: only offers from sellers online now, at the reference offer's quantization.
export function comparableMedian<
  T extends { input: number; quant: string; online: boolean },
>(offers: readonly T[], reference: T) {
  return marketMedian(
    offers
      .filter((offer) => offer.online && offer.quant === reference.quant)
      .map((offer) => offer.input),
  );
}

const family = (name: string) => name.toLowerCase().match(/^[a-z]+/)?.[0] ?? '';
const size = (name: string) => {
  const match = name.toLowerCase().match(/(\d+(?:\.\d+)?)\s*b\b/);
  return match ? Number(match[1]) : null;
};

export function similarFreeModel<T extends { name: string; free: boolean }>(
  models: readonly T[],
  current: string,
) {
  const target = size(current);
  const distance = (item: T) => {
    const value = size(item.name);
    return value === null || target === null
      ? Number.MAX_SAFE_INTEGER
      : Math.abs(value - target);
  };
  const free = models.filter((item) => item.free);
  const same = free.filter((item) => family(item.name) === family(current));
  return [...(same.length ? same : free)].sort(
    (left, right) => distance(left) - distance(right),
  )[0];
}

export function offerRestriction(
  model: { free: boolean; input: number; output: number },
  rates: { enabled: boolean; input: string; output: string },
  account: { limited: boolean; remaining: bigint },
) {
  if (model.free) return '';
  if (!rates.enabled) return 'Paid models are off.';
  if (account.limited && account.remaining === 0n)
    return 'Chat spending limit reached.';
  if (model.input > Number(rates.input) || model.output > Number(rates.output))
    return 'This offer exceeds your rate limits.';
  return '';
}

export function selectedOffer<T extends { input: number; output: number }>(
  model: T,
  seller: { name: string; input: number; output: number; quant: string },
) {
  return {
    ...model,
    input: seller.input,
    output: seller.output,
    quantization: seller.quant,
    sellerName: seller.name,
  };
}

export function activeSetup<K, T extends { keyId: string }>(
  setups: ReadonlyMap<K, T>,
  tool: K,
  active: readonly { id: string }[],
) {
  const setup = setups.get(tool);
  return setup && active.some((item) => item.id === setup.keyId)
    ? setup
    : undefined;
}

export const comparisonLimit = PREVIEW.comparisonLimit;

export function toggleComparison(ids: readonly string[], id: string) {
  if (ids.includes(id)) return ids.filter((item) => item !== id);
  return ids.length < PREVIEW.comparisonLimit ? [...ids, id] : ids;
}

export function latencyOf(model: { id: string }) {
  const { multiplier, modulus, minimumMs, rangeMs } = PREVIEW.latency;
  let hash = 0;
  for (const char of model.id)
    hash = (hash * multiplier + char.charCodeAt(0)) % modulus;
  return minimumMs + (hash % rangeMs);
}

export function quickPicks<
  T extends {
    id: string;
    free: boolean;
    input: number;
    output: number;
    categories?: readonly string[];
  },
>(
  models: readonly T[],
  rates: Parameters<typeof offerRestriction>[1],
  account: Parameters<typeof offerRestriction>[2],
  balance: number,
) {
  const eligible = models.filter(
    (item) =>
      (item.free || balance > 0) && !offerRestriction(item, rates, account),
  );
  eligible.sort(
    (left, right) =>
      Number(right.free) - Number(left.free) ||
      left.input + left.output - (right.input + right.output) ||
      latencyOf(left) - latencyOf(right),
  );
  return {
    coding: eligible.find((item) => item.categories?.includes('coding')),
    reasoning: eligible.find((item) => item.categories?.includes('reasoning')),
    free: eligible.find((item) => item.free),
    cheapest: eligible.find((item) => !item.free),
    fastest: [...eligible].sort(
      (left, right) => latencyOf(left) - latencyOf(right),
    )[0],
  };
}
