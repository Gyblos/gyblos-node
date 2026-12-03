import { stat } from 'node:fs/promises';

import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolPathsIn,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

async function poolStateExists(paths: BatchPoolPaths) {
  try {
    await stat(paths.state);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return false;
    throw error;
  }
}
export async function buyerChannelSource(paths: BatchPoolPaths) {
  try {
    const entries = await inspectBatchPool(paths);
    return {
      pooled: true,
      channels: entries.map((row) => ({
        terms: row.terms,
        stored: row.stored,
      })),
    };
  } catch (error) {
    if (
      !(error instanceof PaymentSessionError) ||
      error.code !== SESSION_CODES.UNVERIFIED ||
      (await poolStateExists(paths))
    )
      throw error;
    const stored = await inspectBatchSession(paths.legacy);
    return {
      pooled: false,
      channels: stored ? [{ terms: stored.terms, stored }] : [],
    };
  }
}
export async function buyerRecoveryChannels(environment: HomeEnvironment) {
  const { channels } = await buyerChannelSource(batchPoolPathsIn(environment));
  return channels.flatMap(({ terms, stored }) => {
    if (!stored || stored.notCreated || stored.released || stored.empty)
      return [];
    return [
      {
        channelId: stored.snapshot.channelId,
        seller: terms.owner,
        sellerNodeId: terms.sellerNodeId,
        depositAtomic: terms.depositAtomic,
        spentAtomic: stored.snapshot.cumulativeAtomic,
        open:
          stored.snapshot.state === SESSION_STATES.OPEN ||
          stored.snapshot.state === SESSION_STATES.CLOSING,
        graceSeconds: terms.withdrawDelaySeconds,
      },
    ];
  });
}
