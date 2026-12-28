// Backpressures session RPC admission within the caller's original ingress deadline; never retries a request.
import { setTimeout as delay } from 'node:timers/promises';

import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import type { ControlAdmission } from '@gyblos/core/control-admission';
import {
  BATCH_METHODS,
  batchError,
  batchFail,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import type { BatchChannelService } from './batch-server';
import { IROH_DEADLINES } from './constants';
import type { createPeerLimiter } from './limiter';

type Collect = <T>(
  peer: string,
  awaited: () => Promise<boolean> | undefined,
  accept: () => Promise<T>,
) => Promise<T>;
export type BatchTurn =
  (() => void) | { busy: () => void; collect: Collect } | undefined;

export function createTurnlessApprovals(most: number): Collect {
  const collecting = new Set<string>();
  return async (peer, awaited, accept) => {
    if (!(await awaited()) || collecting.has(peer) || collecting.size >= most)
      return batchFail(SESSION_CODES.BUSY);
    collecting.add(peer);
    try {
      return await accept();
    } finally {
      collecting.delete(peer);
    }
  };
}

export function turnlessService(
  service: BatchChannelService,
  collect: Collect,
): BatchChannelService {
  return {
    exchange: async (request, peer, ...rest) => {
      if (request.method === BATCH_METHODS.APPROVE)
        return collect(
          peer,
          () => service.awaitsApproval?.(request.params, peer),
          () => service.exchange(request, peer, ...rest),
        );
      return batchFail(
        request.method === BATCH_METHODS.EXECUTE
          ? PAID_EXECUTION_CODES.BUSY
          : SESSION_CODES.BUSY,
      );
    },
    resumeBlock: (approval, peer, signal) =>
      collect(
        peer,
        () => service.awaitsApproval?.(approval, peer),
        async () =>
          service.resumeBlock?.(approval, peer, signal) ??
          batchFail(SESSION_CODES.UNAVAILABLE),
      ),
  };
}

export function uncountedBusy(
  service: BatchChannelService,
  restore: () => void,
): BatchChannelService {
  return {
    ...service,
    async exchange(request, ...rest) {
      try {
        return await service.exchange(request, ...rest);
      } catch (error) {
        if (
          request.method === BATCH_METHODS.EXECUTE &&
          batchError(error).code === PAID_EXECUTION_CODES.BUSY
        )
          restore();
        throw error;
      }
    },
  };
}

export async function admitBatchTurn(
  {
    limiter,
    queries,
    peer,
    allowed,
    serve,
    collect,
  }: {
    limiter: Pick<ReturnType<typeof createPeerLimiter>, 'waitQuery'>;
    queries: ControlAdmission;
    peer: string;
    allowed: () => boolean;
    serve: () => () => void;
    collect: Collect;
  },
  signal: AbortSignal,
): Promise<BatchTurn> {
  if (!allowed()) return undefined;
  const served = serve();
  const lease = await limiter.waitQuery(
    peer,
    AbortSignal.any([signal, AbortSignal.timeout(IROH_DEADLINES.turnWaitMs)]),
  );
  const release = () => {
    served();
    lease?.();
  };
  try {
    signal.throwIfAborted();
    if (allowed()) {
      await admitBatchQuery(queries, peer, signal);
      return lease ? release : { busy: release, collect };
    }
    release();
    return undefined;
  } catch {
    release();
    return undefined;
  }
}

export async function admitBatchQuery(
  admission: ControlAdmission,
  peer: string,
  signal: AbortSignal,
) {
  const connection = admission.openConnection(peer);
  try {
    for (;;) {
      signal.throwIfAborted();
      try {
        connection.beginQuery().finish();
        return;
      } catch (error) {
        if (
          !(error instanceof ControlError) ||
          error.code !== CONTROL_CODES.LIMIT
        )
          throw error;
      }
      // Recheck the actual bucket; waiting neither grants a token nor resets a rate/deadline.
      await delay(
        Math.ceil(
          CONTROL_CAPACITY.millisecondsPerSecond /
            Math.min(CONTROL_CAPACITY.globalRate, CONTROL_CAPACITY.peerRate),
        ),
        undefined,
        { signal },
      );
    }
  } finally {
    connection.close();
  }
}
