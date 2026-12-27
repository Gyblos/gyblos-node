// Owns the public stats use case: turns aggregate rows from the read port into the typed answers of
// GET /v1/stats/network, /v1/stats/models and /v1/stats/sellers/:nodeId (docs/metrics-collector.md).
// Aggregates only: never a receipt, a buyer identity or a raw observation.
import { FIRST_SEEN_KINDS, type FirstSeenKind } from './constants';
import { daysOf, type DayRange } from './days';
import {
  failureEntry,
  originEntry,
  type FailureEntry,
  type OriginEntry,
} from './stats-breakdowns';
import { dayCoverage, type DayCoverage } from './stats-coverage';
import {
  bySide,
  decodeSpeed,
  latency,
  nullable,
  publicBuyers,
  speed,
  type DecodeSpeed,
  type FreeSection,
  type Latency,
  type PaidSection,
  type PublicBuyers,
  type Speed,
} from './stats-shape';
import type {
  DecodeRow,
  FirstTextRow,
  ModelIdentity,
  ModelObservedRow,
  ModelRow,
  ProbeRow,
  SellerModelRow,
  StatsReader,
  TotalsRow,
} from './stats-store';

export interface StatsEnvelope extends DayRange {
  // The formula version of every row in the answer, or null when the range has no data or rows
  // still differ (a recompute after a formula change is under way).
  formulaVersion: number | null;
  // When the newest row in the answer was computed; null when the range has no data.
  aggregatedAt: number | null;
}
type Sides<F, P> = {
  free: (FreeSection & F) | null;
  paid: (PaidSection & P) | null;
};
type NetworkSide = {
  conflicts: number;
  activeSellers: number;
  modelsServed: number;
} & PublicBuyers;
export interface NetworkDay extends Sides<NetworkSide, NetworkSide> {
  day: string;
  coverage: DayCoverage;
  demandModels: number;
  demandTotal: number;
  observed: {
    buyerLatency: { firstToken: Latency; total: Latency };
    routes: { direct: number; relay: number; unknown: number };
  } | null;
  demand: {
    modelId: string;
    unserved: number;
    refusedBeforeSelection: number;
    connectFailed: number;
  }[];
  // Requests by the buyer application that reported them; failures by side, application and reason.
  origins: OriginEntry[];
  failures: FailureEntry[];
}
export interface ModelEntry<F = object, P = object> extends Sides<F, P> {
  modelId: string;
  variant: string | null;
  quantization: string | null;
}
export interface BuyerTotals {
  allTime: PublicBuyers;
  newInRange: PublicBuyers;
}
export interface NetworkStats extends StatsEnvelope {
  completeThrough: string | null;
  days: NetworkDay[];
  buyerTotals: { free: BuyerTotals; paid: BuyerTotals };
}
// What buyers saw and how fast the engine generated, on one side of one model; null without any
// observation joined to a receipt of that side.
export interface ModelObserved {
  // Buyer-measured, streaming requests only: from the start of the attempt with the chosen seller
  // (the buyer's local payment and tokenizer startup, session setup and channel opening included;
  // discovery and quotes not) to the first streamed text delivered.
  buyerFirstToken: Latency;
  // Output tokens per second of the engine's own generation time, as sellers report it; only engines
  // that report a generation time (prompt processing left out). Either metric is empty (no samples)
  // when only the other has data.
  engineSpeed: Speed;
}
type ModelSide = {
  sellers: number;
  observed: ModelObserved | null;
  decode: DecodeSpeed | null;
};
export type DecodeSide = { decode: DecodeSpeed | null };
export type SellerSide = DecodeSide & { firstText: Latency | null };
export interface ModelStats extends StatsEnvelope {
  models: ModelEntry<ModelSide, ModelSide>[];
}
export interface ProbeEntry {
  modelId: string;
  variant: string | null;
  quantization: string | null;
  completed: number;
  failed: number;
  firstText: Latency | null;
  decode: DecodeSpeed | null;
}
export interface SellerStats extends StatsEnvelope {
  nodeId: string;
  days: ({ day: string } & Sides<PublicBuyers, PublicBuyers>)[];
  models: ModelEntry<SellerSide, SellerSide>[];
  probe: ProbeEntry[];
}

export function probeEntries(rows: readonly ProbeRow[]): ProbeEntry[] {
  return rows.map((row) => {
    const firstText = latency(row.firstTextHist);
    return {
      modelId: row.modelId,
      variant: nullable(row.variant),
      quantization: nullable(row.quantization),
      completed: row.completed,
      failed: row.failed,
      firstText: firstText.samples ? firstText : null,
      decode: decodeSpeed(row.tpotHist, row.tokensPerSecondHist),
    };
  });
}

export function decodeOf(rows: readonly DecodeRow[]) {
  const byKey = new Map(rows.map((row) => [modelKey(row), row]));
  return (row: ModelRow | SellerModelRow) => {
    const found = byKey.get(modelKey(row));
    return found
      ? decodeSpeed(found.tpotHist, found.tokensPerSecondHist)
      : null;
  };
}
export function sellerSideOf(
  decode: readonly DecodeRow[],
  firstText: readonly FirstTextRow[],
) {
  const decodeFor = decodeOf(decode);
  const byKey = new Map(firstText.map((row) => [modelKey(row), row]));
  return (row: SellerModelRow): SellerSide => {
    const found = byKey.get(modelKey(row));
    const value = found && latency(found.firstTextHist);
    return { decode: decodeFor(row), firstText: value?.samples ? value : null };
  };
}
const modelKey = (row: {
  modelId: string;
  variant: string;
  quantization: string;
  paid: number;
}) => JSON.stringify([row.modelId, row.variant, row.quantization, row.paid]);

// What the answer's envelope needs from any row: when it was computed and with which formula
// versions (one version for a plain aggregate row, a min/max pair for grouped totals).
interface Computed {
  aggregatedAt: number | null;
  minVersion: number | null;
  maxVersion: number | null;
}
export const fromTotals = (row: TotalsRow): Computed => ({
  aggregatedAt: row.aggregatedAt,
  minVersion: row.minFormulaVersion,
  maxVersion: row.maxFormulaVersion,
});
export const fromRow = (row: {
  aggregatedAt: number;
  formulaVersion: number;
}): Computed => ({
  aggregatedAt: row.aggregatedAt,
  minVersion: row.formulaVersion,
  maxVersion: row.formulaVersion,
});

export function envelope<R extends object = DayRange>(
  range: R,
  rows: readonly Computed[],
): R & Omit<StatsEnvelope, keyof DayRange> {
  let aggregatedAt: number | null = null;
  const versions = new Set<number | null>();
  for (const row of rows) {
    if (
      row.aggregatedAt !== null &&
      (aggregatedAt === null || row.aggregatedAt > aggregatedAt)
    )
      aggregatedAt = row.aggregatedAt;
    versions.add(row.minVersion);
    versions.add(row.maxVersion);
  }
  const [only] = versions;
  return {
    ...range,
    formulaVersion: versions.size === 1 && only !== undefined ? only : null,
    aggregatedAt,
  };
}

// Groups rows by a key once, so per-day assembly is linear in the rows.
export function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows)
    groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

export async function networkStats(
  reader: StatsReader,
  range: DayRange,
  today: string,
): Promise<NetworkStats> {
  const {
    coverage,
    network,
    observed,
    demand,
    origins,
    failures,
    buyerTotals,
  } = await reader.network(range, today);
  const covered = dayCoverage(coverage, range, today);
  const buyersByKind = new Map(buyerTotals.map((row) => [row.kind, row]));
  const totalsOf = (kind: FirstSeenKind): BuyerTotals => {
    const row = buyersByKind.get(kind);
    return {
      allTime: publicBuyers(row?.allTime),
      newInRange: publicBuyers(row?.newInRange),
    };
  };
  const originsByDay = groupBy(origins, (row) => row.day);
  const failuresByDay = groupBy(failures, (row) => row.day);
  const networkByDay = groupBy(network, (row) => row.day);
  const observedByDay = new Map(observed.map((row) => [row.day, row]));
  const demandByDay = groupBy(demand, (row) => row.day);
  const days = covered.days.map(({ day, ...extra }): NetworkDay => {
    const seen = observedByDay.get(day);
    return {
      day,
      ...extra,
      ...bySide(networkByDay.get(day) ?? [], (row) => ({
        conflicts: row.conflicts,
        activeSellers: row.activeSellers,
        modelsServed: row.modelsServed,
        // Free buyers are distinct NodeIds, paid buyers distinct wallets: never add them up.
        ...publicBuyers(row.buyers),
      })),
      observed: seen
        ? {
            buyerLatency: {
              firstToken: latency(seen.buyerFirstTokenHist),
              total: latency(seen.buyerTotalHist),
            },
            routes: {
              direct: seen.routeDirect,
              relay: seen.routeRelay,
              unknown: seen.routeUnknown,
            },
          }
        : null,
      demand: (demandByDay.get(day) ?? []).map((row) => ({
        modelId: row.modelId,
        unserved: row.unserved,
        refusedBeforeSelection: row.refusedBeforeSelection,
        connectFailed: row.connectFailed,
      })),
      origins: (originsByDay.get(day) ?? []).map(originEntry),
      failures: (failuresByDay.get(day) ?? []).map(failureEntry),
    };
  });
  return {
    ...envelope(range, [
      ...network.map(fromTotals),
      ...observed.map(fromRow),
      ...demand.map(fromRow),
      ...origins.map(fromRow),
      ...failures.map(fromRow),
    ]),
    completeThrough: covered.completeThrough,
    days,
    buyerTotals: {
      free: totalsOf(FIRST_SEEN_KINDS.BUYER_FREE),
      paid: totalsOf(FIRST_SEEN_KINDS.BUYER_PAID),
    },
  };
}

// Joins the free and paid rows of each model, keeping the reader's order (most completed first).
export function modelEntries<
  T extends ModelRow | SellerModelRow,
  E extends object,
>(rows: readonly T[], extra: (row: T) => E): ModelEntry<E, E>[] {
  const groups = groupBy(rows, (row) =>
    JSON.stringify([row.modelId, row.variant, row.quantization]),
  );
  return [...groups.values()].map((group) => ({
    modelId: group[0]!.modelId,
    variant: nullable(group[0]!.variant),
    quantization: nullable(group[0]!.quantization),
    ...bySide(group, extra),
  }));
}

export async function modelStats(
  reader: StatsReader,
  range: DayRange,
  exact?: ModelIdentity,
): Promise<ModelStats> {
  const { models: rows, observed, decode } = await reader.models(range, exact);
  const key = (row: ModelRow | ModelObservedRow) =>
    JSON.stringify([row.modelId, row.variant, row.quantization, row.paid]);
  const seen = new Map(observed.map((row) => [key(row), row]));
  const decodeFor = decodeOf(decode);
  return {
    ...envelope(range, rows.map(fromTotals)),
    models: modelEntries(rows, (row) => {
      const found = seen.get(key(row));
      return {
        sellers: row.sellers,
        decode: decodeFor(row),
        observed: found
          ? {
              buyerFirstToken: latency(found.buyerFirstTokenHist),
              engineSpeed: speed(found.engineTpsHist),
            }
          : null,
      };
    }),
  };
}

export async function sellerStats(
  reader: StatsReader,
  nodeId: string,
  range: DayRange,
): Promise<SellerStats> {
  const { days, models, buyers, decode, firstText, probe } =
    await reader.seller(nodeId, range);
  const daysByDay = groupBy(days, (row) => row.day);
  const buyersOf = new Map(
    buyers.map((row) => [`${row.day}/${row.paid}`, row.buyers]),
  );
  return {
    nodeId,
    ...envelope(range, [...days, ...models].map(fromTotals)),
    days: daysOf(range).map((day) => ({
      day,
      ...bySide(daysByDay.get(day) ?? [], (row) =>
        publicBuyers(buyersOf.get(`${day}/${row.paid}`)),
      ),
    })),
    models: modelEntries(models, sellerSideOf(decode, firstText)),
    probe: probeEntries(probe),
  };
}
