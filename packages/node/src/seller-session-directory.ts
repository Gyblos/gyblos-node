import {
  batchSessionTerminal,
  type BatchSellerRegistry,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  batchError,
  batchFail,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import type { BatchStreamTextEvent } from '@gyblos/protocol/batch-stream';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type {
  BatchBlockExchange,
  BatchExchangeTail,
} from '@gyblos/transport-iroh/batch-server';

import { createLongRequestBudget } from './seller-long-requests';
import {
  startSellerSessions,
  type SellerSessionHost,
  type SellerSessionOptions,
} from './seller-sessions';

export interface SellerSessionComposition {
  registry: BatchSellerRegistry;
  longRequests?: boolean;
  requireBuyerAccess?: boolean;
  maxOperations?: number;
}
type Common = Omit<SellerSessionOptions, 'buyerNodeId' | 'backend'>;
type Options = Common & SellerSessionComposition;
interface State {
  options: Options;
  hosts: Map<string, SellerSessionHost>;
  turns: Map<string, Promise<unknown>>;
  opening: Promise<unknown>;
  openings: number;
  closed: boolean;
  long: ReturnType<typeof createLongRequestBudget>;
}
async function host(state: State, peer: string) {
  let current = state.hosts.get(peer);
  if (!current) {
    current = await startSellerSessions({
      ...state.options,
      buyerNodeId: peer,
      admit: () => admit(state, peer),
      backend: state.options.registry.backend(peer),
    });
    state.hosts.set(peer, current);
  }
  return current;
}
async function admit(state: State, peer: string) {
  // The host calls this only after checking the signed quote. Timers can settle
  // channels while a buyer is offline; release those handles before admitting more.
  const retired = new Map<string, SellerSessionHost>();
  const allowed = await state.options.registry.permits(peer, (entries) => {
    const retained = new Set(entries.map((entry) => entry.buyerNodeId));
    for (const [buyer, current] of state.hosts) {
      if (buyer !== peer && !retained.has(buyer)) retired.set(buyer, current);
    }
  });
  await Promise.all(
    [...retired]
      .filter(
        ([buyer, current]) =>
          !state.turns.has(buyer) && state.hosts.get(buyer) === current,
      )
      .map(([buyer, current]) =>
        turn(state, buyer, async () => {
          await current.close();
          state.hosts.delete(buyer);
        }),
      ),
  );
  if (!allowed) return batchFail(SESSION_CODES.BUSY);
}
async function turn<T>(state: State, peer: string, execute: () => Promise<T>) {
  const operation = Promise.resolve().then(execute);
  state.turns.set(peer, operation);
  try {
    return await operation;
  } finally {
    state.turns.delete(peer);
  }
}
async function openInTurn<T>(
  state: State,
  signal: AbortSignal,
  execute: () => Promise<T>,
) {
  if (state.openings >= Math.max(1, Math.floor(operations(state) / 2)))
    return batchFail(SESSION_CODES.BUSY);
  state.openings++;
  const operation = state.opening.then(() => {
    if (state.closed) return batchFail(SESSION_CODES.UNAVAILABLE);
    signal.throwIfAborted();
    return execute();
  });
  state.opening = operation.catch(() => {});
  try {
    return await operation;
  } finally {
    state.openings--;
  }
}
const operations = (state: State) => state.options.maxOperations ?? 1;
async function run<T>(
  state: State,
  peer: string,
  signal: AbortSignal,
  execute: () => Promise<T>,
) {
  if (state.closed) return batchFail(SESSION_CODES.UNAVAILABLE);
  if (state.turns.has(peer) || state.turns.size >= operations(state))
    return batchFail(SESSION_CODES.BUSY);
  signal.throwIfAborted();
  try {
    return await turn(state, peer, execute);
  } catch (error) {
    throw batchError(error);
  }
}
async function close(state: State) {
  state.closed = true;
  await Promise.allSettled(state.turns.values());
  await Promise.allSettled(
    [...state.hosts.values()].map((current) => current.close()),
  );
}
function observeOutput(
  onDelta:
    ((text: string, event: BatchStreamTextEvent) => Promise<void>) | undefined,
  blocks: BatchBlockExchange | undefined,
) {
  let published = false;
  return {
    published: () => published,
    onDelta: onDelta
      ? async (text: string, event: BatchStreamTextEvent) => {
          await onDelta(text, event);
          if (text) published = true;
        }
      : undefined,
    blocks: blocks
      ? async (
          checkpoint: Parameters<BatchBlockExchange>[0],
          accept: Parameters<BatchBlockExchange>[1],
        ) => {
          if (!checkpoint.terminal && checkpoint.text) published = true;
          await blocks(checkpoint, accept);
        }
      : undefined,
  };
}
function exchange(
  state: State,
  request: BatchChannelRequest,
  peer: string,
  signal: AbortSignal,
  ...tail: BatchExchangeTail
) {
  const [onDelta, blocks, blockMode, route, onFragment] = tail;
  return run(state, peer, signal, async () => {
    signal.throwIfAborted();
    if (
      state.options.requireBuyerAccess &&
      'quote' in request.params &&
      !request.params.quote.offer.buyerAccess
    )
      return batchFail(SESSION_CODES.BINDING);
    const cut = state.long.admit(request, peer);
    const current = await host(state, peer);
    const charged = current.chargedAtomic?.();
    const output = observeOutput(onDelta, blocks);
    try {
      const serve = () =>
        current.service.exchange(
          request,
          peer,
          signal,
          output.onDelta,
          output.blocks,
          blockMode,
          route,
          onFragment,
        );
      const reply = await (request.method === BATCH_METHODS.OPEN
        ? openInTurn(state, signal, serve)
        : serve());
      if (cut && current.chargedAtomic?.() === charged) cut.unpaid();
      if (request.method === BATCH_METHODS.APPROVE)
        state.long.approved(
          peer,
          request.params.bill.requestId,
          request.params.voucher.channelId,
        );
      return reply;
    } catch (error) {
      if (cut && current.chargedAtomic?.() === charged)
        cut.failed(batchError(error).code, output.published());
      throw error;
    } finally {
      // An OPEN with a lost acknowledgement still owns its live recovery timer.
      if (!current.ownsSession?.()) {
        state.hosts.delete(peer);
        await current.close();
      }
    }
  });
}
export async function startSellerSessionHost(
  options: Options,
): Promise<SellerSessionHost> {
  const entries = await options.registry.list();
  const state: State = {
    options,
    hosts: new Map(),
    turns: new Map(),
    opening: Promise.resolve(),
    openings: 0,
    closed: false,
    long: createLongRequestBudget(options.longRequests ?? true, options.now),
  };
  try {
    // Recovery does not depend on the newly configured capacity.
    for (const entry of entries)
      if (!batchSessionTerminal(entry.stored))
        await host(state, entry.buyerNodeId);
  } catch (error) {
    await close(state);
    throw error;
  }
  return {
    service: {
      exchange: (request, peer, signal, ...tail) =>
        exchange(state, request, peer, signal, ...tail),
      resumeBlock: (approval, peer, signal) =>
        run(state, peer, signal, async () => {
          if (
            !state.hosts.has(peer) &&
            !(await state.options.registry.backend(peer).inspect())?.recoverable
          )
            return batchFail(SESSION_CODES.UNAVAILABLE);
          const current = await host(state, peer);
          if (!current.service.resumeBlock)
            return batchFail(SESSION_CODES.UNAVAILABLE);
          const ack = await current.service.resumeBlock(approval, peer, signal);
          state.long.approved(peer, approval.requestId, approval.channelId);
          return ack;
        }),
    },
    close: () => close(state),
  };
}
