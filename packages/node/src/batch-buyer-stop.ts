import { setTimeout as sleep } from 'node:timers/promises';

import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import type { SessionStopTarget } from '@gyblos/protocol/session-stop';
import type {
  BatchBlockClient,
  BatchDestination,
} from '@gyblos/transport-iroh/batch-client';
import { createSessionStopClient } from '@gyblos/transport-iroh/batch-stop-client';

import type { BuyerBatchContext, BuyerStopping } from './batch-buyer-types';
import { BUYER_STOP } from './constants';
import { bounded } from './operation';

type Emit = (text: string) => Promise<void>;

const stopClient = <Remote extends BatchDestination>({
  options,
  terms,
}: BuyerBatchContext<Remote>) =>
  createSessionStopClient(
    options.endpoint,
    options.destination,
    terms.sellerNodeId,
    options.transport,
  );

export async function stopAbandoned<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  { channelId, requestId }: SessionStopTarget,
  signal: AbortSignal,
) {
  const client = stopClient(context);
  const limit = AbortSignal.any([
    signal,
    AbortSignal.timeout(BUYER_STOP.noticeMs),
  ]);
  try {
    while (await bounded(client.stop({ channelId, requestId }), limit))
      await sleep(BUYER_STOP.retryMs, undefined, { signal: limit });
  } catch {
    signal.throwIfAborted();
  } finally {
    client.close();
  }
}

function stopExecution<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  target: SessionStopTarget,
  { halt, cut: cancel }: BuyerStopping,
) {
  const cut = new AbortController();
  let signing = false;
  let late = false;
  let last = false;
  const fail = () => {
    late = signing;
    if (signing) return;
    cut.abort();
    cancel?.();
  };
  let timer: NodeJS.Timeout | undefined;
  let ended = false;
  const notify = async () => {
    const client = stopClient(context);
    try {
      while (
        !ended &&
        !(await bounded(
          client.stop(target),
          AbortSignal.timeout(BUYER_STOP.noticeMs),
        ))
      )
        await sleep(BUYER_STOP.retryMs);
    } catch {
      if (!ended) fail();
    } finally {
      client.close();
    }
  };
  const stop = () => {
    if (timer || ended) return;
    timer = setTimeout(fail, BUYER_STOP.settleMs);
    void notify();
  };
  halt.addEventListener('abort', stop, { once: true });
  if (halt.aborted) stop();
  return {
    cut: cut.signal,
    deliver:
      (emit: Emit): Emit =>
      async (text) => {
        try {
          await emit(text);
        } catch {
          stop();
        }
        if (!last) signing = false;
        if (late) fail();
      },
    blocks: (client: BatchBlockClient): BatchBlockClient => ({
      ...client,
      approve(intent, check) {
        signing = true;
        last = intent.terminal;
        return client.approve(intent, check);
      },
    }),
    close() {
      ended = true;
      clearTimeout(timer);
      halt.removeEventListener('abort', stop);
    },
  };
}

export function stoppableContext<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  target: SessionStopTarget,
): BuyerBatchContext<Remote> {
  const stopping = context.options.stopping?.(target.requestId);
  if (!stopping) return context;
  return {
    ...context,
    rpc: async (method, params, signal, onDelta, blocks, ...rest) => {
      if (method !== BATCH_METHODS.EXECUTE)
        return context.rpc(method, params, signal, onDelta, blocks, ...rest);
      const stop = stopExecution(context, target, stopping);
      try {
        return await context.rpc(
          method,
          params,
          signal ? AbortSignal.any([signal, stop.cut]) : stop.cut,
          onDelta && stop.deliver(onDelta),
          blocks && stop.blocks(blocks),
          ...rest,
        );
      } finally {
        stop.close();
      }
    },
  };
}
