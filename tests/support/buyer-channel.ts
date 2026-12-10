import assert from 'node:assert/strict';

import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';

export async function buyerChannelPaths(
  nodeId?: string,
  environment: HomeEnvironment = process.env,
) {
  const pool = batchPoolPathsIn(environment);
  const entries = await inspectBatchPool(pool);
  if (entries.length === 0 && nodeId === undefined) return pool.legacy;
  const entry =
    nodeId === undefined
      ? entries.length === 1
        ? entries[0]
        : undefined
      : entries.find((row) => row.terms.sellerNodeId === nodeId);
  if (!entry) return assert.fail('expected one buyer channel for the seller');
  return entry.legacy
    ? pool.legacy
    : batchPoolChannelPaths(pool, entry.terms.sellerNodeId);
}

export async function buyerChannel(
  nodeId?: string,
  environment: HomeEnvironment = process.env,
) {
  return inspectBatchSession(await buyerChannelPaths(nodeId, environment));
}
