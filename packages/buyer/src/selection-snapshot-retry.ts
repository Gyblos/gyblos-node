import { setTimeout as delay } from 'node:timers/promises';

import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION, SELLER_FAILURE_PHASES } from './constants';
import { SellerRefusal } from './control';
import type { SnapshotCache } from './selection-cache';

export async function retryBusySnapshot<T>(
  read: () => Promise<T>,
  deadline: AbortSignal,
  report: (
    phase: typeof SELLER_FAILURE_PHASES.CONNECT,
    code: typeof CONTROL_CODES.BUSY,
  ) => void,
) {
  let retried = false;
  for (;;) {
    try {
      return await read();
    } catch (error) {
      if (
        !(error instanceof SellerRefusal) ||
        error.code !== CONTROL_CODES.BUSY
      )
        throw error;
      if (retried || deadline.aborted) break;
      await delay(BUYER_SELECTION.snapshotBusyRetryMs, undefined, {
        signal: deadline,
      }).catch((cause: unknown) => {
        if (!deadline.aborted) throw cause;
      });
      if (deadline.aborted) break;
      retried = true;
    }
  }
  report(SELLER_FAILURE_PHASES.CONNECT, CONTROL_CODES.BUSY);
  return undefined;
}

export function forgetStale(
  dependencies: { renewing?: Set<string>; snapshots?: SnapshotCache },
  nodeId: string,
) {
  dependencies.renewing?.add(nodeId);
  dependencies.snapshots?.drop(nodeId);
  return null;
}
