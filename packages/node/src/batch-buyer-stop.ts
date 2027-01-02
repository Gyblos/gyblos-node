import { setTimeout as sleep } from 'node:timers/promises';

import { BATCH_METHODS, batchFail } from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';
import type { SessionBlockBuyer } from '@gyblos/protocol/session-blocks';
import type { SessionStopTarget } from '@gyblos/protocol/session-stop';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import type {
  BatchBlockClient,
  BatchDestination,
} from '@gyblos/transport-iroh/batch-client';
import { createSessionStopClient } from '@gyblos/transport-iroh/batch-stop-client';

import type { BuyerBatchContext, BuyerStopping } from './batch-buyer-types';
import { BUYER_ADMISSION_DIAGNOSTICS, BUYER_STOP } from './constants';
import { confirmedWindowRelease } from './managed-receipt';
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

export function releaseWindowKey<Remote extends BatchDestination>(
  { options, terms }: BuyerBatchContext<Remote>,
  { requestId, requestDigest: executionDigest, maxAtomic }: SessionRequest,
) {
  const keyId = options.credentialId?.(requestId);
  const release = options.unsentRelease?.(requestId);
  if (!keyId || !release) return;
  const { sellerNodeId } = terms;
  const ref = { keyId, requestId, executionDigest, maxAtomic, sellerNodeId };
  return (proof?: Parameters<typeof confirmedWindowRelease>[1]) =>
    release(proof ? confirmedWindowRelease(ref, proof) : ref);
}

export async function admitBuyerBlocks<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  buyer: SessionBlockBuyer,
  channelId: string,
  pending: SessionRequest,
  digest: string,
  signal: AbortSignal,
  check: () => void,
  wait?: Promise<void>,
) {
  try {
    check();
    if (wait) await bounded(wait, signal);
    signal.throwIfAborted();
  } catch (error) {
    if (buyer.blockWindow && signal.aborted)
      await cancelAdmission(context, channelId, pending);
    throw error;
  }
  const admission = buyer.beginBlocks(pending, digest);
  try {
    const grant = await bounded(admission, signal);
    if (!grant.fresh) return batchFail(SESSION_CODES.BINDING);
    check();
  } catch (error) {
    if (buyer.blockWindow)
      await cancelAdmission(context, channelId, pending, admission);
    throw error;
  }
}

async function cancelAdmission<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  channelId: string,
  pending: SessionRequest,
  admission?: ReturnType<SessionBlockBuyer['beginBlocks']>,
) {
  const { options } = context;
  const release = releaseWindowKey(context, pending);
  const cleanup = async () => {
    if (admission) {
      const grant = await admission.catch(() => undefined);
      if (!grant?.fresh) return;
      if (!options.buyer.releaseDeclined)
        return batchFail(SESSION_CODES.UNAVAILABLE);
      await options.buyer.releaseDeclined(channelId, pending, false);
    }
    await release?.();
  };
  await bounded(cleanup(), AbortSignal.timeout(BUYER_STOP.noticeMs)).catch(
    () => {
      const { component, operation, phase, code } = BUYER_ADMISSION_DIAGNOSTICS;
      createDiagnostics({
        component,
        operation,
        phases: [phase],
        codes: [code],
        sink: options.diagnostics,
      })
        .start()
        .report({ phase, code });
    },
  );
}
