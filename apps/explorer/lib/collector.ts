// Owns the read of the metrics collector's public stats API: fetched, checked at the boundary
// (collector-shape.ts) on each render; the collector caches its answers at the edge.

import { cache } from 'react';

import {
  aggregatedAt,
  optionalNetworkBuyers,
  parseHistoryStart,
  parseModel,
  parseNetworkDay,
  parseWindowRows,
  type ModelStat,
  type NetworkBuyers,
  type UtcNetworkDay,
  type WindowDay,
} from './collector-shape';
import { NETWORKS, type ExplorerNetwork } from './config';
import { ALL_TIME, RANGE } from './constants';
import type { RangeDays, StatsWindow } from './range';
import { requestNow } from './request-now';
import { readCompleteDays, readWindow, windowBuckets } from './stats-window';
import { unservedBaseline, withNotes } from './usage';
import { list } from './validate';

export type {
  NetworkBuyers,
  NetworkDay,
  Totals,
  WindowDay,
} from './collector-shape';

export interface WindowNetwork {
  start: number;
  historyStart: number | null;
  days: WindowDay[];
  version: number | null;
  updated: number | null;
}

const version = (body: Record<string, unknown>) =>
  typeof body.formulaVersion === 'number' ? body.formulaVersion : null;

export async function getWindowNetwork(
  window: StatsWindow,
  days: readonly { day: string; note?: string }[],
  withCuts = true,
  network: ExplorerNetwork = NETWORKS.devnet,
): Promise<WindowNetwork | null> {
  try {
    const body = await readWindow('network', window, withCuts, network);
    return {
      start: window.start,
      historyStart: parseHistoryStart(body.historyStart),
      days: withNotes(
        parseWindowRows(windowBuckets(body, window, withCuts), days),
        days,
      ),
      version: version(body),
      updated: aggregatedAt(body) || null,
    };
  } catch {
    return null;
  }
}

export async function getWindowModels(
  window: StatsWindow,
  network: ExplorerNetwork = NETWORKS.devnet,
) {
  try {
    const body = await readWindow('models', window, false, network);
    return {
      aggregatedAt: aggregatedAt(body) || null,
      models: list(body.models, 'models.models').map(parseModel),
      error: null,
    };
  } catch (error) {
    return {
      aggregatedAt: null,
      models: [],
      error: error instanceof Error ? error.message : 'collector unavailable',
    };
  }
}

export interface CompleteDays {
  days: UtcNetworkDay[];
  models: ModelStat[];
  buyerTotals: NetworkBuyers | null;
  version: number | null;
  error: string | null;
}

export const getCompleteDays = cache(
  async (
    days: RangeDays,
    before = false,
    source: ExplorerNetwork = NETWORKS.devnet,
  ): Promise<CompleteDays> => {
    const now = requestNow();
    try {
      const [network, models] = await Promise.all([
        readCompleteDays('network', days, now, before, source),
        readCompleteDays('models', days, now, before, source),
      ]);
      return {
        days: list(network.days, 'network.days').map(parseNetworkDay),
        models: list(models.models, 'models.models').map(parseModel),
        buyerTotals: optionalNetworkBuyers(network.buyerTotals),
        version: version(network),
        error: null,
      };
    } catch (error) {
      return {
        days: [],
        models: [],
        buyerTotals: null,
        version: null,
        error: error instanceof Error ? error.message : 'collector unavailable',
      };
    }
  },
);

export async function getUnservedBaseline(
  days: RangeDays,
  network: ExplorerNetwork = NETWORKS.devnet,
) {
  const span = days === ALL_TIME ? RANGE.allComparisonDays : days;
  const [recent, before] = await Promise.all([
    getCompleteDays(span, false, network),
    getCompleteDays(span, true, network),
  ]);
  return unservedBaseline(recent, before);
}
