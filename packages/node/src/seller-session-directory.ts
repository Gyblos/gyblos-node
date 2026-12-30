import {
  batchSessionTerminal,
  type BatchSellerRegistry,
  type BatchSellerRegistryEntry,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  batchError,
  batchFail,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionBlockApproval } from '@gyblos/protocol/session-blocks';
import type { BatchExchangeTail } from '@gyblos/transport-iroh/batch-server';

import { OPERATIONS_PER_SLOT } from './constants';
import { createIdlePlaces } from './idle-place';
import {
  createLongRequestBudget,
  cutToolCall,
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
  blockWindow?: number;
  registry: BatchSellerRegistry;
  longRequests?: boolean;
  requireBuyerAccess?: boolean;
  maxOperations?: number;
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
  turns: Map<string, Promise<unknown>>;
  parallel: Map<string, Set<Promise<unknown>>>;
  openings: Map<string, Promise<unknown>>;
  retiring: Map<string, Promise<void>>;
  closed: boolean;
  long: ReturnType<typeof createLongRequestBudget>;
  stops: ReturnType<typeof createSellerStops>;
  idlePlaces: ReturnType<typeof createIdlePlaces>;
}
async function host(state: State, peer: string) {
  await state.retiring.get(peer);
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
function retire(state: State, peer: string, current: SellerSessionHost) {
  state.hosts.delete(peer);
  const closing = current.close().finally(() => state.retiring.delete(peer));
  state.retiring.set(peer, closing);
  return closing;
}
async function admit(state: State, peer: string) {
  // The host calls this only after checking the signed quote. Timers can settle
  // channels while a buyer is offline; release those handles before admitting more.
  const retired: Promise<void>[] = [];
  let held: readonly BatchSellerRegistryEntry[] = [];
  const allowed = await state.options.registry.permits(peer, (entries) => {
    held = entries;
    const retained = new Set(entries.map((entry) => entry.buyerNodeId));
    for (const [buyer, current] of state.hosts) {
      if (
        buyer !== peer &&
        !retained.has(buyer) &&
        !state.openings.has(buyer) &&
        !state.parallel.has(buyer) &&
        !state.turns.has(buyer)
      )
        retired.push(retire(state, buyer, current));
    }
  });
  await Promise.all(retired);
  if (allowed) return;
  state.idlePlaces.request(held, () => whileFull(state, peer));
  return batchFail(SESSION_CODES.BUSY);
}
async function whileFull({ options }: State, peer: string) {
  let held: readonly BatchSellerRegistryEntry[] = [];
  const allowed = await options.registry.permits(peer, (entries) => {
    held = entries;
  });
  return allowed ? [] : held;
}
function closeQuiet(state: State, buyer: string, starting: () => boolean) {
  return state.hosts
    .get(buyer)
    ?.closeQuiet?.(
      () =>
        !state.turns.has(buyer) &&
        !state.parallel.has(buyer) &&
        !state.openings.has(buyer) &&
        starting(),
    );
}
const operations = (state: State) => state.options.maxOperations ?? 1;
const places = (state: State) =>
  Math.max(OPERATIONS_PER_SLOT, operations(state));
const used = (state: State) =>
  state.turns.size +
  [...state.parallel.values()].reduce((sum, set) => sum + set.size, 0);
const allTaken = (state: State) =>
  used(state) + state.openings.size >= places(state);
function requireFree(state: State, peer: string) {
  if (state.closed) return batchFail(SESSION_CODES.UNAVAILABLE);
  if (
    state.parallel.has(peer) ||
    state.turns.has(peer) ||
    state.openings.has(peer)
  )
    return batchFail(SESSION_CODES.BUSY);
}
async function occupy<T>(
  occupied: Map<string, Promise<unknown>>,
  peer: string,
  signal: AbortSignal,
  execute: () => Promise<T>,
) {
  signal.throwIfAborted();
  const operation = Promise.resolve().then(execute);
  occupied.set(peer, operation);
  try {
    return await operation;
  } catch (error) {
    throw batchError(error);
  } finally {
    occupied.delete(peer);
  }
}
async function run<T>(
  state: State,
  peer: string,
  signal: AbortSignal,
  execute: () => Promise<T>,
  method?: BatchChannelRequest['method'],
) {
  requireFree(state, peer);
  if (used(state) >= operations(state) || allTaken(state))
    return batchFail(
      method === BATCH_METHODS.EXECUTE
        ? PAID_EXECUTION_CODES.BUSY
        : SESSION_CODES.BUSY,
    );
  return occupy(state.turns, peer, signal, execute);
}
async function openBeside<T>(
  state: State,
  peer: string,
  signal: AbortSignal,
  execute: () => Promise<T>,
) {
  requireFree(state, peer);
  if (state.openings.size >= places(state) / 2 || allTaken(state))
    return batchFail(SESSION_CODES.BUSY);
  return occupy(state.openings, peer, signal, execute);
}
async function close(state: State) {
  state.closed = true;
  await Promise.allSettled([
    ...state.turns.values(),
    ...Array.from(state.parallel.values()).flatMap((set) => [...set]),
    ...state.openings.values(),
  ]);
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
  if (bill.chargedAtomic !== '0')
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
  const charged = current.chargedAtomic?.();
  try {
    return await current.service.resumeBlock(approval, peer, signal);
  } finally {
    if (current.chargedAtomic?.() !== charged)
      state.long.approved(peer, approval.requestId, approval.channelId);
  }
}
function usesWindow(method: BatchChannelRequest['method']) {
  return (
    method === BATCH_METHODS.PREPARE ||
    method === BATCH_METHODS.OPEN ||
    method === BATCH_METHODS.EXECUTE
  );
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
  if (own && request.method === BATCH_METHODS.SNAPSHOT)
    return own.service.exchange(request, peer, signal);
  const opensChannel =
    request.method === BATCH_METHODS.OPEN && !own?.channelOpen?.();
  const work = async () => {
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
    let failed = false;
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
      if (cut && current.chargedAtomic?.() === charged) {
        if (cutToolCall(request, reply)) cut.toolCallCut();
        else cut.unpaid(output.unpaidTokens(reply));
      }
      return reply;
    } catch (error) {
      failed = true;
      if (
        cut &&
        current.chargedAtomic?.() === charged &&
        output.cut(error, signal, halted)
      )
        cut.unpaid(output.unpaidTokens());
      else if (output.stopped(error, halted)) cut?.stopped();
      throw error;
    } finally {
      // An OPEN with a lost acknowledgement still owns its live recovery timer.
      if (!current.ownsSession?.()) {
        state.hosts.delete(peer);
        await current.close().catch((error: unknown) => {
          if (!failed) throw error;
        });
      }
    }
  };
  if (
    state.options.blockWindow &&
    own?.service.fundedWindow?.(peer) &&
    blockMode &&
    usesWindow(request.method)
  )
    return parallelTurn(state, peer, work);
  return opensChannel
    ? openBeside(state, peer, signal, work)
    : run(state, peer, signal, work, request.method);
}
export async function startSellerSessionHost(
  options: Options,
): Promise<SellerSessionHost> {
  const entries = await options.registry.list();
  const state: State = {
    options,
    hosts: new Map(),
    turns: new Map(),
    parallel: new Map(),
    openings: new Map(),
    retiring: new Map(),
    closed: false,
    long: createLongRequestBudget(options.longRequests ?? true, options.now),
    stops: createSellerStops(),
    idlePlaces: createIdlePlaces(options.now, (buyer, starting) =>
      closeQuiet(state, buyer, starting),
    ),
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
      blockWindow: options.blockWindow,
      channelOpen: (peer) => state.hosts.get(peer)?.channelOpen?.() ?? false,
      async sessionWindow(peer, channelId) {
        if (state.closed || !channelId) return undefined;
        const current = state.hosts.get(peer);
        if (current) return current.service.sessionWindow?.(peer, channelId);
        const stored = await options.registry.backend(peer).inspect();
        return stored?.terms.buyerNodeId === peer &&
          stored.snapshot.channelId === channelId
          ? !!stored.blockWindow
          : undefined;
      },
      fundedWindow: (peer) =>
        state.hosts.get(peer)?.service.fundedWindow?.(peer),
      stop: state.stops.stop,
      running: state.stops.running,
      awaitsApproval: (approval, peer) =>
        state.hosts.get(peer)?.service.awaitsApproval?.(approval, peer),
      topUp: async (request, peer) => {
        const own = state.closed ? undefined : state.hosts.get(peer);
        if (!own?.service.topUp) return batchFail(SESSION_CODES.UNAVAILABLE);
        return own.service.topUp(request, peer);
      },
      exchange: (request, peer, signal, ...tail) =>
        exchange(state, request, peer, signal, ...tail),
      resumeBlock: (approval, peer, signal) => {
        const own = state.hosts.get(peer);
        if (own) return resumeBlock(state, own, approval, peer, signal);
        return run(state, peer, signal, async () => {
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

async function parallelTurn<T>(
  state: State,
  peer: string,
  work: () => Promise<T>,
) {
  const active = state.parallel.get(peer) ?? new Set<Promise<unknown>>();
  if (
    state.closed ||
    state.openings.has(peer) ||
    state.turns.has(peer) ||
    active.size >= (state.options.blockWindow ?? 1) ||
    used(state) >= operations(state) ||
    allTaken(state)
  )
    return batchFail(SESSION_CODES.BUSY);
  const running = Promise.resolve().then(work);
  active.add(running);
  state.parallel.set(peer, active);
  try {
    return await running;
  } catch (error) {
    throw batchError(error);
  } finally {
    active.delete(running);
    if (!active.size) state.parallel.delete(peer);
  }
}
