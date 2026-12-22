import {
  parseSellerWindow,
  type ModelStat,
  type SellerDay,
} from './collector-shape';
import { type ExplorerNetwork } from './config';
import type { StatsWindow } from './range';
import { readWindow, windowBuckets } from './stats-window';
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
  withCuts: boolean,
  network: ExplorerNetwork,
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
