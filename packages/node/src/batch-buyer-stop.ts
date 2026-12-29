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

type Emit = (text: string, reasoning?: boolean) => Promise<void>;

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
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  } finally {
    client.close();
  }
}

function cutOutsideSignature(abort: () => void) {
  let signing = false;
  let last = false;
  let late = false;
  let graceUsed = false;
  let timer: NodeJS.Timeout | undefined;
  const cut = () => {
    late = signing;
    if (!signing) abort();
  };
  const cutLater = () => {
    timer = setTimeout(cut, BUYER_STOP.settleMs);
  };
  return {
    cutLater,
    refused() {
      graceUsed = true;
      cut();
    },
    signing(terminal: boolean) {
      signing = true;
      last = terminal;
    },
    delivered() {
      if (last) return;
      signing = false;
      if (!late) return;
      if (graceUsed) return abort();
      graceUsed = true;
      late = false;
      cutLater();
    },
    close: () => clearTimeout(timer),
  };
}

function stopExecution<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  target: SessionStopTarget,
  { halt, cut: cancel }: BuyerStopping,
) {
  const cut = new AbortController();
  const connection = cutOutsideSignature(() => {
    cut.abort();
    cancel?.();
  });
  let stopped = false;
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
        await sleep(
          Math.min(
            BUYER_STOP.retryMs * 2 ** client.refusals(),
            BUYER_STOP.retryMaxMs,
          ),
        );
    } catch {
      if (!ended) connection.refused();
    } finally {
      client.close();
    }
  };
  const stop = () => {
    if (stopped || ended) return;
    stopped = true;
    connection.cutLater();
    void notify();
  };
  halt.addEventListener('abort', stop, { once: true });
  if (halt.aborted) stop();
  return {
    cut: cut.signal,
    deliver:
      (emit: Emit): Emit =>
      async (text, reasoning) => {
        try {
          await emit(text, reasoning);
        } catch {
          stop();
        }
        if (!ended) connection.delivered();
      },
    blocks: (client: BatchBlockClient): BatchBlockClient => ({
      ...client,
      approve(intent, check) {
        connection.signing(intent.terminal);
        return client.approve(intent, check);
      },
    }),
    close() {
      ended = true;
      connection.close();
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
