import {
  parseSellerDays,
  parseSellerWindow,
  type ModelStat,
  type SellerDay,
} from './collector-shape';
import type { RangeDays, StatsWindow } from './range';
import { requestNow } from './request-now';
import { readCompleteDays, readWindow, windowBuckets } from './stats-window';

export interface SellerStats {
  aggregatedAt: number | null;
  days: SellerDay[];
  models: ModelStat[];
  error: string | null;
}

export async function getSellerStats(
  nodeId: string,
  window: StatsWindow,
  days: readonly { day: string }[],
  withCuts = true,
): Promise<SellerStats> {
  try {
    const body = await readWindow(
      `sellers/${encodeURIComponent(nodeId)}`,
      window,
      withCuts,
    );
    return {
      ...parseSellerWindow(body, windowBuckets(body, window, withCuts), days),
      error: null,
    };
  } catch (error) {
    return {
      aggregatedAt: null,
      days: [],
      models: [],
      error: error instanceof Error ? error.message : 'seller unavailable',
    };
  }
}

export async function getSellerUtcDays(nodeId: string, days: RangeDays) {
  try {
    const body = await readCompleteDays(
      `sellers/${encodeURIComponent(nodeId)}`,
      days,
      requestNow(),
    );
    return { days: parseSellerDays(body), error: null };
  } catch (error) {
    return {
      days: [],
      error: error instanceof Error ? error.message : 'seller unavailable',
    };
  }
}
