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
  throw new Error(`not implemented: ${netAtomicPerMtok}`);
}

export function medianOf(values: readonly bigint[]): bigint | null {
  throw new Error(`not implemented: ${values.length}`);
}

export function weightedMedian(
  entries: readonly { value: bigint; count: number }[],
): bigint | null {
  throw new Error(`not implemented: ${entries.length}`);
}

export function priceRows(inputs: PriceInputs): PriceRow[] {
  throw new Error(`not implemented: ${inputs.listed.length}`);
}
