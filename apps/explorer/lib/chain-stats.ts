import {
  parseChainStats,
  parseProgramDays,
  type ChainSnapshot,
} from './chain-shape';
import { NETWORKS, type ExplorerNetwork } from './config';
import type { RangeDays, StatsWindow } from './range';
import { requestNow } from './request-now';
import { readCompleteDays, readWindow, windowBuckets } from './stats-window';

export type { ChainSnapshot } from './chain-shape';

export async function getChainStats(
  window: StatsWindow,
  days: readonly { day: string }[],
  withCuts = true,
  network: ExplorerNetwork = NETWORKS.devnet,
): Promise<ChainSnapshot> {
  try {
    const body = await readWindow('chain', window, withCuts, network);
    return {
      ...parseChainStats(body, windowBuckets(body, window, withCuts), days),
      error: null,
    };
  } catch (error) {
    return {
      aggregatedAt: null,
      backfillDone: null,
      days: [],
      error: error instanceof Error ? error.message : 'chain stats unavailable',
    };
  }
}

export async function getProgramDays(
  days: RangeDays,
  network: ExplorerNetwork = NETWORKS.devnet,
) {
  try {
    const body = await readCompleteDays(
      'chain',
      days,
      requestNow(),
      false,
      network,
    );
    return { days: parseProgramDays(body), error: null };
  } catch (error) {
    return {
      days: [],
      error: error instanceof Error ? error.message : 'chain stats unavailable',
    };
  }
}
