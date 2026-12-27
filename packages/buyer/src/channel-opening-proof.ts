import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

import type { openReuseWindow } from './channel-reuse';

type Window = Pick<ReturnType<typeof openReuseWindow>, 'begin' | 'settle'>;
type Stored = (
  nodeId: string,
  signal: AbortSignal,
) => Promise<{ key: string } | undefined>;

function proven(
  reads: Window,
  stored: Stored,
  nodeId: string,
  buyer: SessionBuyer,
): SessionBuyer {
  const recovery = buyer.openingRecovery;
  if (!recovery) return buyer;
  return {
    ...buyer,
    openingRecovery: {
      ...recovery,
      async status(signal) {
        const found = await stored(nodeId, signal).catch(() => undefined);
        if (!found) return recovery.status(signal);
        const unsigned = buyer.snapshot().cumulativeAtomic === '0';
        const token = reads.begin(found.key);
        const status = await recovery.status(signal);
        reads.settle(
          found.key,
          token,
          unsigned && status === OPENING_STATUS.PRESENT,
        );
        return status;
      },
    },
  };
}

export async function provingOpenings(
  reads: Window,
  stored: Stored,
  opened: Promise<BatchBuyerPool>,
): Promise<BatchBuyerPool> {
  const pool = await opened;
  return {
    ...pool,
    async backend(nodeId) {
      const backend = await pool.backend(nodeId);
      return {
        ...backend,
        create: async (terms) =>
          proven(reads, stored, nodeId, await backend.create(terms)),
      };
    },
  };
}
