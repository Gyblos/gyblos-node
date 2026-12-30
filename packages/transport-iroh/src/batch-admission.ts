// Backpressures session RPC admission within the caller's original ingress deadline; never retries a request.
import { setTimeout as delay } from 'node:timers/promises';

import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import type { ControlAdmission } from '@gyblos/core/control-admission';
import {
  BATCH_METHODS,
  batchError,
  batchFail,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeadline } from './batch-io';
import { windowLaunch } from './batch-quota';
import type { BatchChannelService } from './batch-server';
import { IROH_DEADLINES } from './constants';
import type { createPeerLimiter } from './limiter';

type Collect = <T>(
  peer: string,
  awaited: () => Promise<boolean> | undefined,
  accept: () => Promise<T>,
) => Promise<T>;
interface WindowPermit {
  release(): void;
  launch(request?: BatchChannelRequest): boolean;
  control(): Promise<void>;
}
export type BatchTurn =
  | (() => void)
  | { busy: () => void; collect: Collect }
  | WindowPermit
  | undefined;
export type EnterStream = (
  signal: AbortSignal,
) => BatchTurn | Promise<BatchTurn>;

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

export function negotiatedService(
  service: BatchChannelService,
  windowed: boolean,
): BatchChannelService | undefined {
  if (
    windowed
      ? !service.blockWindow
      : service.blockWindow && !service.sessionWindow
  )
    return undefined;
  const check = async (
    peer: string,
    channelId: string,
    signal: AbortSignal,
  ) => {
    const saved = service.sessionWindow
      ? await service.sessionWindow(peer, channelId)
      : Boolean(service.blockWindow);
    signal.throwIfAborted();
    if (saved !== windowed) batchFail(SESSION_CODES.BINDING);
  };
  return {
    ...service,
    async exchange(request, peer, signal, ...rest) {
      const { params } = request;
      if ('quote' in params) {
        if (Boolean(params.quote.offer.blockWindow) !== windowed)
          return batchFail(SESSION_CODES.BINDING);
      } else {
        const channelId =
          'voucher' in params ? params.voucher.channelId : params.channelId;
        await check(peer, channelId, signal);
      }
      return service.exchange(request, peer, signal, ...rest);
    },
    async resumeBlock(approval, peer, signal) {
      await check(peer, approval.channelId, signal);
      if (!service.resumeBlock) return batchFail(SESSION_CODES.UNAVAILABLE);
      return service.resumeBlock(approval, peer, signal);
    },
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
    batchSessions,
  }: {
    limiter: Pick<
      ReturnType<typeof createPeerLimiter>,
      'waitQuery' | 'windowFrame'
    >;
    batchSessions?: BatchChannelService;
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
  const window = batchSessions?.blockWindow;
  const lease = await limiter.waitQuery(
    peer,
    AbortSignal.any([signal, AbortSignal.timeout(IROH_DEADLINES.turnWaitMs)]),
    window,
  );
  const release = () => {
    served();
    lease?.();
  };
  try {
    signal.throwIfAborted();
    if (allowed()) {
      const control = () => admitBatchQuery(queries, peer, signal);
      const funded = lease && window && batchSessions?.fundedWindow?.(peer);
      const refund =
        window &&
        funded &&
        limiter.windowFrame(peer, Math.min(window, funded.width));
      if (funded && refund) {
        return {
          release,
          control: async () => {
            await control();
            refund();
          },
          launch: (request) =>
            windowLaunch(
              batchSessions?.fundedWindow?.(peer),
              funded.channelId,
              request,
            ),
        };
      }
      await control();
      return lease ? release : { busy: release, collect };
    }
    release();
    return undefined;
  } catch {
    release();
    return undefined;
  }
}

export function authorizeWindow(
  permit: NonNullable<BatchTurn>,
  deadline: number,
  cancel: (reason?: Error) => void,
) {
  if (typeof permit === 'function' || 'busy' in permit) return undefined;
  return async (request?: BatchChannelRequest) => {
    if (permit.launch(request)) return;
    const left = deadline - performance.now();
    if (left <= 0) return cancel();
    await batchDeadline(permit.control(), left, cancel);
  };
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
