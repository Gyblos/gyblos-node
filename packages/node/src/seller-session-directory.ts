// Routes authenticated buyers to separate financial hosts while preserving one global foreground turn.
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
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionBlockApproval } from '@gyblos/protocol/session-blocks';
import type { BatchExchangeTail } from '@gyblos/transport-iroh/batch-server';

import {
  createLongRequestBudget,
  mayRunLong,
  observeOutput,
} from './seller-long-requests';
import {
  startSellerSessions,
  type SellerSessionHost,
  type SellerSessionOptions,
} from './seller-sessions';
import { createSellerStops } from './stopped-generation';

export interface SellerSessionComposition {
  registry: BatchSellerRegistry;
  longRequests?: boolean;
  requireBuyerAccess?: boolean;
}
type Common = Omit<SellerSessionOptions, 'buyerNodeId' | 'backend'>;
type Options = Common & SellerSessionComposition;
type ApproveRequest = Extract<
  BatchChannelRequest,
  { method: typeof BATCH_METHODS.APPROVE }
>;
interface State {
  options: Options;
  hosts: Map<string, SellerSessionHost>;
  active?: Promise<unknown>;
  closed: boolean;
  long: ReturnType<typeof createLongRequestBudget>;
  stops: ReturnType<typeof createSellerStops>;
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
  for (const [buyer, current] of retired) {
    await current.close();
    state.hosts.delete(buyer);
  }
  if (!allowed) return batchFail(SESSION_CODES.BUSY);
}
async function run<T>(
  state: State,
  signal: AbortSignal,
  execute: () => Promise<T>,
) {
  if (state.closed) return batchFail(SESSION_CODES.UNAVAILABLE);
  if (state.active) return batchFail(SESSION_CODES.BUSY);
  signal.throwIfAborted();
  const operation = Promise.resolve().then(execute);
  state.active = operation;
  try {
    return await operation;
  } catch (error) {
    throw batchError(error);
  } finally {
    state.active = undefined;
  }
}
async function close(state: State) {
  state.closed = true;
  await state.active?.catch(() => {});
  await Promise.allSettled(
    [...state.hosts.values()].map((current) => current.close()),
  );
}
async function approve(
  state: State,
  current: SellerSessionHost,
  request: ApproveRequest,
  peer: string,
  signal: AbortSignal,
) {
  const reply = await current.service.exchange(request, peer, signal);
  const { bill, voucher } = request.params;
  state.long.approved(peer, bill.requestId, voucher.channelId);
  return reply;
}
async function resumeBlock(
  state: State,
  current: SellerSessionHost,
  approval: SessionBlockApproval,
  peer: string,
  signal: AbortSignal,
) {
  if (!current.service.resumeBlock) return batchFail(SESSION_CODES.UNAVAILABLE);
  const ack = await current.service.resumeBlock(approval, peer, signal);
  state.long.approved(peer, approval.requestId, approval.channelId);
  return ack;
}
function exchange(
  state: State,
  request: BatchChannelRequest,
  peer: string,
  signal: AbortSignal,
  ...tail: BatchExchangeTail
) {
  const [onDelta, blocks, blockMode, route, onFragment] = tail;
  const own = state.hosts.get(peer);
  if (own && request.method === BATCH_METHODS.APPROVE)
    return approve(state, own, request, peer, signal);
  return run(state, signal, async () => {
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
    const output = observeOutput(onDelta, blocks, mayRunLong(request));
    let halted: AbortSignal | undefined;
    try {
      const reply = await state.stops.run(request, peer, (halt) => {
        halted = halt;
        return current.service.exchange(
          request,
          peer,
          signal,
          output.onDelta,
          output.blocks,
          blockMode,
          route,
          onFragment,
          halt,
        );
      });
      if (cut && current.chargedAtomic?.() === charged) cut.unpaid();
      return reply;
    } catch (error) {
      if (
        cut &&
        current.chargedAtomic?.() === charged &&
        output.cut(error, signal, halted)
      )
        cut.unpaid();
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
    closed: false,
    long: createLongRequestBudget(options.longRequests ?? true, options.now),
    stops: createSellerStops(),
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
      stop: state.stops.stop,
      exchange: (request, peer, signal, ...tail) =>
        exchange(state, request, peer, signal, ...tail),
      resumeBlock: (approval, peer, signal) => {
        const own = state.hosts.get(peer);
        if (own) return resumeBlock(state, own, approval, peer, signal);
        return run(state, signal, async () => {
          const backend = state.options.registry.backend(peer);
          if (!(await backend.inspect())?.recoverable)
            return batchFail(SESSION_CODES.UNAVAILABLE);
          const current = await host(state, peer);
          return resumeBlock(state, current, approval, peer, signal);
        });
      },
    },
    close: () => close(state),
  };
}
