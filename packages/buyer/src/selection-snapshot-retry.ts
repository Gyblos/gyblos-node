import { setTimeout as delay } from 'node:timers/promises';

import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION, SELLER_FAILURE_PHASES } from './constants';
import { SellerRefusal } from './control';
import type { SelectionDecision } from './selection';
import type { BuyerSelectionConfig } from './selection-config';
import {
  reportSellerFailure,
  type SellerFailureCode,
  type SellerFailureReporter,
} from './seller-failures';

const CHANNEL_WAITS_MS = BUYER_SELECTION.renewalWaitsMs.filter(
  (waitMs) => waitMs < BUYER_SELECTION.windowMs,
);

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

export function channelSeller({
  request,
  pinnedNodeId,
  previousSeller,
}: Pick<BuyerSelectionConfig, 'request' | 'pinnedNodeId' | 'previousSeller'>) {
  return request.maxAtomic === '0' || pinnedNodeId ? undefined : previousSeller;
}

export function channelWait(
  config: BuyerSelectionConfig,
  stale: Set<string>,
  report: SellerFailureReporter | undefined,
) {
  const nodeId = channelSeller(config);
  let last: SellerFailureCode | undefined;
  const occupied = (answered: boolean) =>
    last === CONTROL_CODES.BUSY ||
    (answered &&
      (last === CONTROL_CODES.STALE ||
        (last === undefined && nodeId !== undefined && stale.has(nodeId))));
  return {
    onSellerFailure: ((failure) => {
      if (failure.nodeId === nodeId) last = failure.code;
      reportSellerFailure(report, failure);
    }) satisfies SellerFailureReporter,
    async settle(
      result: SelectionDecision,
      ask: (config: BuyerSelectionConfig) => Promise<SelectionDecision>,
      pause: (ms: number, signal?: AbortSignal) => Promise<unknown>,
      signal?: AbortSignal,
    ) {
      if (!nodeId || (result.ok && result.winner.candidate.nodeId === nodeId))
        return result;
      for (const waitMs of CHANNEL_WAITS_MS) {
        if (signal?.aborted || !occupied(result.ok)) break;
        await pause(waitMs, signal);
        if (signal?.aborted) break;
        last = undefined;
        stale.delete(nodeId);
        const own = await ask({ ...config, pinnedNodeId: nodeId });
        if (own.ok) return own;
      }
      return result;
    },
  };
}
