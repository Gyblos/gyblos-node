import { parseChainStats, type ChainSnapshot } from './chain-shape';
import { type ExplorerNetwork } from './config';
import type { StatsWindow } from './range';
import { readWindow, windowBuckets } from './stats-window';

export type { ChainSnapshot } from './chain-shape';

export async function getChainStats(
  window: StatsWindow,
  days: readonly { day: string }[],
  withCuts: boolean,
  network: ExplorerNetwork,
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
