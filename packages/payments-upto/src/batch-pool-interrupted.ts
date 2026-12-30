import { openingClaimed, unfundedOpening } from './batch-opening-proof';
import { poolChild, poolPaths } from './batch-pool-store';
import type { BatchPoolOptions, PoolRow } from './batch-pool-types';
import { initialRecord } from './batch-session-common';
import { hasQuestions } from './batch-session-questions';
import { openBatchStore } from './batch-session-store';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export async function markInterruptedOpenings(
  { paths, now }: Pick<BatchPoolOptions, 'paths' | 'now'>,
  rows: PoolRow[],
) {
  for (const row of rows) {
    if (row.legacy || !row.ready || row.requestId === null) continue;
    const record = await poolChild(paths, row);
    if (
      !record.opening ||
      openingClaimed(record) ||
      !unfundedOpening(record) ||
      hasQuestions(record)
    )
      continue;
    const store = await openBatchStore(
      { terms: row.terms, paths: poolPaths(paths, row), now },
      initialRecord(row.terms, now(), record.maxInFlight),
      true,
    );
    try {
      await store.update((state) => {
        state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] = state.channelId;
      });
    } finally {
      await store.dispose();
    }
  }
}
