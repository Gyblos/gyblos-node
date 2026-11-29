import type { AGGREGATES, CoverageState } from './constants';
import type { ModelEntry } from './stats';
import type { FreeSection, PaidSection } from './stats-shape';
import type { Bucket } from './windows';

export interface WindowEnvelope extends Bucket {
  range?: typeof AGGREGATES.allTimeRange;
  formulaVersion: number | null;
  aggregatedAt: number | null;
}
export interface TotalsBucket extends Bucket {
  coverage: CoverageState;
  free: FreeSection | null;
  paid: PaidSection | null;
}
type Sellers = { sellers: number };
export interface NetworkWindowStats extends WindowEnvelope {
  buckets: TotalsBucket[];
}
export interface ModelWindowStats extends WindowEnvelope {
  models: ModelEntry<Sellers, Sellers>[];
}
export interface SellerWindowStats extends WindowEnvelope {
  nodeId: string;
  buckets: TotalsBucket[];
  models: ModelEntry[];
}
