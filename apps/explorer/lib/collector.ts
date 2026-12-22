// Owns the read of the metrics collector's public stats API: fetched, checked at the boundary
// (collector-shape.ts) on each render; the collector caches its answers at the edge.

import { cache } from 'react';

import {
  optionalNetworkBuyers,
  parseModel,
  parseNetworkDay,
  parseWindowRows,
  type ModelStat,
  type NetworkBuyers,
  type UtcNetworkDay,
  type WindowDay,
} from './collector-shape';
import { type ExplorerNetwork } from './config';
import type { RangeDays, StatsWindow } from './range';
import { requestNow } from './request-now';
import { readCompleteDays, readWindow, windowBuckets } from './stats-window';
import { list } from './validate';

export type {
  NetworkBuyers,
  NetworkDay,
  Totals,
  WindowDay,
} from './collector-shape';

export async function getWindowNetwork(
  window: StatsWindow,
  days: readonly { day: string }[],
  withCuts: boolean,
  network: ExplorerNetwork,
): Promise<{ days: WindowDay[] } | null> {
  try {
    const body = await readWindow('network', window, withCuts, network);
    return {
      days: parseWindowRows(windowBuckets(body, window, withCuts), days),
    };
  } catch {
    return null;
  }
}

export async function getWindowModels(
  window: StatsWindow,
  network: ExplorerNetwork,
) {
  try {
    const body = await readWindow('models', window, false, network);
    return {
      models: list(body.models, 'models.models').map(parseModel),
      error: null,
    };
  } catch (error) {
    return {
      models: [],
      error: error instanceof Error ? error.message : 'collector unavailable',
    };
  }
}

export interface CompleteDays {
  days: UtcNetworkDay[];
  models: ModelStat[];
  buyerTotals: NetworkBuyers | null;
  error: string | null;
}

export const getCompleteDays = cache(
  async (days: RangeDays, network: ExplorerNetwork): Promise<CompleteDays> => {
    const now = requestNow();
    try {
      const [networkBody, models] = await Promise.all([
        readCompleteDays('network', days, now, network),
        readCompleteDays('models', days, now, network),
      ]);
      return {
        days: list(networkBody.days, 'network.days').map(parseNetworkDay),
        models: list(models.models, 'models.models').map(parseModel),
        buyerTotals: optionalNetworkBuyers(networkBody.buyerTotals),
        error: null,
      };
    } catch (error) {
      return {
        days: [],
        models: [],
        buyerTotals: null,
        error: error instanceof Error ? error.message : 'collector unavailable',
      };
    }
  },
);
