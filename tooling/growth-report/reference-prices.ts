export interface MatchedReference {
  modelId: string;
  status: 'matched';
  openRouterId: string;
  inputUsdPerMtok: string;
  outputUsdPerMtok: string;
  date: string;
  sourceUrl: string;
}

export interface UnmatchedReference {
  modelId: string;
  status: 'no_exact_listing';
  date: string;
  sourceUrl: string;
  reason: string;
}

export type ReferencePrice = MatchedReference | UnmatchedReference;

export function parseReferencePrices(value: unknown): ReferencePrice[] {
  throw new Error(`not implemented: ${typeof value}`);
}

export function outputAtomicOf(usdPerMtok: string): bigint {
  throw new Error(`not implemented: ${usdPerMtok}`);
}

export function readReferencePrices(path: string): ReferencePrice[] {
  throw new Error(`not implemented: ${path}`);
}
