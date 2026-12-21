import { PROTOCOL_FEE } from '@gyblos/config/network';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';

import { GROWTH_REPORT } from './constants';
import type { Exclusions } from './metrics';
import type { ReferencePrice } from './reference-prices';

export interface ListedOffer {
  modelId: string;
  nodeId: string;
  outputAtomic: string;
}

export interface PaidPriceGroup {
  modelId: string;
  sellerNodeId: string;
  buyerNodeId: string;
  payer: string;
  outputAtomic: string;
  receipts: number;
}

export interface PriceRow {
  modelId: string;
  listings: number;
  listedLowest: bigint | null;
  listedMedian: bigint | null;
  reference: ReferencePrice | null;
  paidBuyers: number;
  paidMedian: bigint | null;
}

export interface PriceInputs {
  listed: ListedOffer[];
  paid: PaidPriceGroup[];
  references: ReferencePrice[];
  exclusions: Exclusions;
}

export function grossAtomicOf(netAtomicPerMtok: string): bigint {
  return BigInt(grossAtomicPerMtok(netAtomicPerMtok, PROTOCOL_FEE.bps));
}

function valueAt(
  sorted: readonly { value: bigint; count: number }[],
  index: number,
): bigint {
  let seen = 0;
  for (const entry of sorted) {
    seen += entry.count;
    if (index < seen) return entry.value;
  }
  return 0n;
}

export function weightedMedian(
  entries: readonly { value: bigint; count: number }[],
): bigint | null {
  const sorted = entries
    .filter((entry) => entry.count > 0)
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  const total = sorted.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) return null;
  const low = valueAt(sorted, Math.floor((total - 1) / 2));
  const high = valueAt(sorted, Math.floor(total / 2));
  return (low + high) / 2n;
}

export function medianOf(values: readonly bigint[]): bigint | null {
  return weightedMedian(values.map((value) => ({ value, count: 1 })));
}

const lowestOf = (values: readonly bigint[]): bigint | null =>
  values.length === 0
    ? null
    : values.reduce((low, value) => (value < low ? value : low));

export function priceRows(inputs: PriceInputs): PriceRow[] {
  const { exclusions } = inputs;
  const listedByModel = new Map<string, bigint[]>();
  for (const offer of inputs.listed) {
    if (exclusions.nodes.has(offer.nodeId)) continue;
    const values = listedByModel.get(offer.modelId) ?? [];
    values.push(grossAtomicOf(offer.outputAtomic));
    listedByModel.set(offer.modelId, values);
  }
  const paidByModel = new Map<string, PaidPriceGroup[]>();
  for (const group of inputs.paid) {
    if (
      exclusions.nodes.has(group.sellerNodeId) ||
      exclusions.nodes.has(group.buyerNodeId) ||
      exclusions.wallets.has(group.payer)
    )
      continue;
    const groups = paidByModel.get(group.modelId) ?? [];
    groups.push(group);
    paidByModel.set(group.modelId, groups);
  }
  const modelIds = [
    ...new Set([...listedByModel.keys(), ...paidByModel.keys()]),
  ].sort();
  return modelIds.map((modelId) => {
    const offers = listedByModel.get(modelId) ?? [];
    const groups = paidByModel.get(modelId) ?? [];
    const paidBuyers = new Set(groups.map((group) => group.payer)).size;
    const paidMedian =
      paidBuyers >= GROWTH_REPORT.paidPriceMinBuyers
        ? weightedMedian(
            groups.map((group) => ({
              value: grossAtomicOf(group.outputAtomic),
              count: group.receipts,
            })),
          )
        : null;
    return {
      modelId,
      listings: offers.length,
      listedLowest: lowestOf(offers),
      listedMedian: medianOf(offers),
      reference:
        inputs.references.find((reference) => reference.modelId === modelId) ??
        null,
      paidBuyers,
      paidMedian,
    };
  });
}
