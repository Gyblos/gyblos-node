// Owns the stats read port: what the public stats use case needs from aggregate storage. Row types
// come from the aggregate schema; the D1 adapter is stats-read.ts.
import type { ModelSelection } from '@gyblos/protocol/control-types';

import type {
  COLLECTOR_ROUTES,
  CollectorChain,
  FirstSeenKind,
} from './constants';
import type { DayRange } from './days';
import type {
  aggDemandDaily,
  aggObservedDaily,
  aggSellerDaily,
  ReceiptTotals,
} from './schema-aggregates';
import type { aggFailuresDaily, aggOriginDaily } from './schema-breakdowns';
import type { aggChainDaily } from './schema-chain';
import type { CoverageRows } from './stats-coverage';
import type { StatsWindow } from './windows';

// Summed receipt totals of grouped rows, with the newest computation time and the formula versions
// they were computed with.
export type TotalsRow = ReceiptTotals & {
  aggregatedAt: number | null;
  minFormulaVersion: number | null;
  maxFormulaVersion: number | null;
};
export type NetworkRow = TotalsRow & {
  day: string;
  conflicts: number;
  activeSellers: number;
  buyers: number;
  modelsServed: number;
};
export type ModelRow = SellerModelRow & { sellers: number };
type ModelColumns = Pick<
  typeof aggSellerDaily.$inferSelect,
  'modelId' | 'variant' | 'quantization'
>;
// Per-model observations summed over the range, per paid flag.
export interface ModelObservedRow extends ModelColumns {
  paid: number;
  buyerFirstTokenHist: string;
  engineTpsHist: string;
}
export interface DecodeRow extends ModelColumns {
  paid: number;
  tpotHist: string;
  tokensPerSecondHist: string;
}
export interface FirstTextRow extends ModelColumns {
  paid: number;
  firstTextHist: string;
}
export interface ProbeRow extends ModelColumns {
  completed: number;
  failed: number;
  firstTextHist: string;
  tpotHist: string;
  tokensPerSecondHist: string;
}
export type SellerDayRow = TotalsRow & { day: string };
export type SellerModelRow = TotalsRow & ModelColumns;
export interface SellerBuyersRow {
  day: string;
  paid: number;
  buyers: number;
}
export interface BuyerTotalsRow {
  kind: FirstSeenKind;
  allTime: number;
  newInRange: number;
}
export type ObservedRow = typeof aggObservedDaily.$inferSelect;
export type DemandRow = typeof aggDemandDaily.$inferSelect;
export type ChainDayRow = typeof aggChainDaily.$inferSelect;
export type OriginRow = typeof aggOriginDaily.$inferSelect;
export type FailureRow = typeof aggFailuresDaily.$inferSelect;
export interface ChainIndexState {
  backfillDone: boolean;
  updatedAt: number;
  payoutsReadTo: number | null;
}

export type StatsResource = (typeof COLLECTOR_ROUTES)[
  'STATS_NETWORK' | 'STATS_MODELS' | 'STATS_SELLER' | 'STATS_CHAIN'];

type InBucket<T> = T & { bucket: number };
export interface WindowCoverageRows {
  days: { day: string; cutoff: number }[];
  pending: { day: string }[];
  scannedAt: number | null;
  receiptStart: { day: string | null }[];
  eventStart: { at: number | null }[];
}
export type ChainInstructionBucketRow = InBucket<
  Pick<
    ChainDayRow,
    | 'transactions'
    | 'opens'
    | 'settles'
    | 'topUps'
    | 'settleAndSeals'
    | 'requestCloses'
    | 'seals'
    | 'distributes'
    | 'reclaims'
    | 'channels'
    | 'payers'
    | 'payees'
    | 'depositedAtomic'
  >
>;
export type ChainPayoutBucketRow = InBucket<
  Pick<
    ChainDayRow,
    | 'gyblosFeesAtomic'
    | 'programTreasuryAtomic'
    | 'refundedAtomic'
    | 'paidOutAtomic'
  >
>;
export interface StatsWindowReader {
  networkWindow(window: StatsWindow): Promise<{
    totals: InBucket<TotalsRow>[];
    coverage: WindowCoverageRows;
  }>;
  modelsWindow(window: StatsWindow): Promise<{
    models: ModelRow[];
    decode: DecodeRow[];
  }>;
  sellerWindow(
    nodeId: string,
    window: StatsWindow,
  ): Promise<{
    totals: InBucket<TotalsRow>[];
    models: SellerModelRow[];
    decode: DecodeRow[];
    firstText: FirstTextRow[];
    probe: ProbeRow[];
    coverage: WindowCoverageRows;
  }>;
  chainWindow(window: StatsWindow): Promise<{
    instructions: ChainInstructionBucketRow[];
    undecodable: InBucket<{ undecodable: number }>[];
    settled: InBucket<{ settledAtomic: string }>[];
    payouts: ChainPayoutBucketRow[];
    index: ChainIndexState | null;
  }>;
}
export type ModelIdentity = ModelSelection;

export interface StatsDayReader {
  firstDay(
    resource: StatsResource,
    to: string,
    nodeId: string,
  ): Promise<string | null>;
  // Network rows per day and paid flag; observed rows per day; demand rows, at most
  // AGGREGATES.maxPublicDemandPerDay per day, largest first.
  // Origin rows per day, paid flag and client; failure rows per day, side, client, event and reason.
  network(
    range: DayRange,
    today: string,
  ): Promise<{
    coverage: CoverageRows;
    network: NetworkRow[];
    observed: ObservedRow[];
    demand: DemandRow[];
    origins: OriginRow[];
    failures: FailureRow[];
    buyerTotals: BuyerTotalsRow[];
  }>;
  // Rows per model and paid flag, at most AGGREGATES.maxPublicModels models, most completed first;
  // observation rows per model and paid flag.
  models(
    range: DayRange,
    exact?: ModelIdentity,
  ): Promise<{
    models: ModelRow[];
    observed: ModelObservedRow[];
    decode: DecodeRow[];
  }>;
  seller(
    nodeId: string,
    range: DayRange,
  ): Promise<{
    days: SellerDayRow[];
    models: SellerModelRow[];
    buyers: SellerBuyersRow[];
    decode: DecodeRow[];
    firstText: FirstTextRow[];
    probe: ProbeRow[];
  }>;
  // Chain rows per day and scope, and the index state.
  chain(
    range: DayRange,
  ): Promise<{ days: ChainDayRow[]; index: ChainIndexState | null }>;
}
export interface StatsReader extends StatsDayReader, StatsWindowReader {
  solana: CollectorChain;
}
