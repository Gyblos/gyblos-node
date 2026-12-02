import {
  parseSellerDays,
  parseSellerWindow,
  type ModelStat,
  type SellerDay,
} from './collector-shape';
import { NETWORKS, type ExplorerNetwork } from './config';
import type { RangeDays, StatsWindow } from './range';
import { requestNow } from './request-now';
import { readCompleteDays, readWindow, windowBuckets } from './stats-window';
import { withNotes } from './usage';

export interface SellerStats {
  aggregatedAt: number | null;
  days: SellerDay[];
  models: ModelStat[];
  error: string | null;
}

export async function getSellerStats(
  nodeId: string,
  window: StatsWindow,
  days: readonly { day: string; note?: string }[],
  withCuts = true,
  network: ExplorerNetwork = NETWORKS.devnet,
): Promise<SellerStats> {
  try {
    const body = await readWindow(
      `sellers/${encodeURIComponent(nodeId)}`,
      window,
      withCuts,
      network,
    );
    const stats = parseSellerWindow(
      body,
      windowBuckets(body, window, withCuts),
      days,
    );
    return { ...stats, days: withNotes(stats.days, days), error: null };
  } catch (error) {
    return {
      aggregatedAt: null,
      days: [],
      models: [],
      error: error instanceof Error ? error.message : 'seller unavailable',
    };
  }
}

export async function getSellerUtcDays(
  nodeId: string,
  days: RangeDays,
  network: ExplorerNetwork = NETWORKS.devnet,
) {
  try {
    const body = await readCompleteDays(
      `sellers/${encodeURIComponent(nodeId)}`,
      days,
      requestNow(),
      false,
      network,
    );
    return { days: parseSellerDays(body), error: null };
  } catch (error) {
    return {
      days: [],
      error: error instanceof Error ? error.message : 'seller unavailable',
    };
  }
}
