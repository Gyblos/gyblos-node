// One bounded in-memory waiter per seller; waiting never opens channels or stores request content.
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_LIMITS } from '@gyblos/config';
import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { BuyerRoutingError } from '@gyblos/core/buyer-routing';
import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';
import {
  OFFER_PRICING_KINDS,
  type OfferPricingKind,
} from '@gyblos/protocol/constants';

export function routeCapacity(options: { windowSize?: () => number }) {
  return Math.max(BUYER_LIMITS.maxConcurrent, options.windowSize?.() ?? 1);
}
export interface QueueCaller {
  owner: symbol;
  kind?: OfferPricingKind;
}
export const mayShare = (caller: QueueCaller) =>
  caller.kind !== OFFER_PRICING_KINDS.FREE;
interface Waiter {
  owner: symbol;
  mayShare: boolean;
  signal: AbortSignal;
  finish(error?: unknown): void;
}
export interface BuyerWaitScope {
  signal: AbortSignal;
  dispose(): void;
}
export function createIdleWaiters(owners: Map<string, symbol>) {
  const checks = new Set<(shared?: string) => void>();
  return {
    idle(nodeId: string, caller: QueueCaller, signal: AbortSignal) {
      const { owner } = caller;
      const sharedAllowed = mayShare(caller);
      return new Promise<void>((resolve, reject) => {
        const done = () => {
          checks.delete(check);
          signal.removeEventListener('abort', abort);
        };
        const check = (shared?: string) => {
          const current = owners.get(nodeId);
          if (current !== undefined && current !== owner) {
            if (shared !== nodeId || !sharedAllowed) return;
          } else owners.set(nodeId, owner);
          done();
          resolve();
        };
        const abort = () => {
          done();
          reject(signal.reason);
        };
        if (signal.aborted) return abort();
        checks.add(check);
        signal.addEventListener('abort', abort, { once: true });
        check();
      });
    },
    notify(shared?: string) {
      for (const check of [...checks]) check(shared);
    },
  };
}
function waitForOwner(
  waiters: Map<string, Waiter>,
  nodeId: string,
  caller: QueueCaller,
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => waiting.finish(signal.reason);
    const waiting: Waiter = {
      owner: caller.owner,
      mayShare: mayShare(caller),
      signal,
      finish(error) {
        if (waiters.get(nodeId) !== waiting) return;
        waiters.delete(nodeId);
        signal.removeEventListener('abort', abort);
        if (error !== undefined) reject(error);
        else resolve();
      },
    };
    waiters.set(nodeId, waiting);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function createBuyerQueue(
  owners: Map<string, symbol>,
  notify: (shared?: string) => void,
  sharing?: (nodeId: string) => boolean,
) {
  const claims = routeClaims(owners);
  const waiters = new Map<string, Waiter>();
  const scopes = new Map<AbortController, () => void>();
  return {
    scope(external: AbortSignal, waitMs: number): BuyerWaitScope {
      const controller = new AbortController();
      const timer = setTimeout(
        () =>
          controller.abort(
            new BuyerRoutingError(BUYER_ROUTING_CODES.QUEUE_TIMEOUT),
          ),
        waitMs,
      );
      const dispose = () => {
        clearTimeout(timer);
        scopes.delete(controller);
      };
      scopes.set(controller, dispose);
      return {
        signal: AbortSignal.any([external, controller.signal]),
        dispose,
      };
    },
    async acquire(nodeId: string, caller: QueueCaller, signal: AbortSignal) {
      const { owner } = caller;
      signal.throwIfAborted();
      if (!owners.has(nodeId) || owners.get(nodeId) === owner) {
        owners.set(nodeId, owner);
        return;
      }
      if (waiters.has(nodeId) || waiters.size >= BUYER_LIMITS.maxConcurrent)
        throw new BuyerRoutingError(BUYER_ROUTING_CODES.BUSY);
      return waitForOwner(waiters, nodeId, caller, signal);
    },
    claim: claims.claim,
    dispatched(nodeId: string) {
      if (!sharing?.(nodeId)) return;
      const waiting = waiters.get(nodeId);
      if (waiting?.mayShare && !waiting.signal.aborted) waiting.finish();
      notify(nodeId);
    },
    release(nodeId: string, owner: symbol) {
      if (claims.retained(nodeId, owner)) return;
      if (owners.get(nodeId) !== owner) return;
      owners.delete(nodeId);
      const waiting = waiters.get(nodeId);
      if (waiting) {
        if (waiting.signal.aborted) waiting.finish(waiting.signal.reason);
        else {
          owners.set(nodeId, waiting.owner);
          waiting.finish();
        }
      }
      notify();
    },
    cancelSeller(nodeId: string, reason: unknown) {
      waiters.get(nodeId)?.finish(reason);
    },
    cancel(reason: unknown) {
      for (const controller of scopes.keys()) controller.abort(reason);
      for (const waiting of [...waiters.values()]) waiting.finish(reason);
    },
    dispose() {
      for (const dispose of [...scopes.values()]) dispose();
    },
  };
}

export function createQuoteQueue() {
  const selections = new Map<string | undefined, Promise<unknown>>();
  return {
    run<T>(scope: string | undefined, select: () => Promise<T>) {
      const previous = selections.get(scope) ?? Promise.resolve();
      const running = previous.then(select, select);
      selections.set(scope, running);
      const clear = () => {
        if (selections.get(scope) === running) selections.delete(scope);
      };
      void running.then(clear, clear);
      return running;
    },
    drain: () => Promise.allSettled(selections.values()),
  };
}

export async function waitForRemoteSeller(signal: AbortSignal) {
  try {
    await delay(BUYER_ROUTING_DEFAULTS.queuePollMs, undefined, { signal });
  } catch {
    signal.throwIfAborted();
  }
}
function routeClaims(owners: Map<string, symbol>) {
  const additional = new Map<string, Set<symbol>>();
  return {
    claim(nodeId: string, owner: symbol, paid: boolean) {
      const primary = owners.get(nodeId);
      if (primary === undefined || primary === owner) owners.set(nodeId, owner);
      else if (!paid) return false;
      else {
        const group = additional.get(nodeId) ?? new Set<symbol>();
        additional.set(nodeId, group.add(owner));
      }
      return true;
    },
    retained(nodeId: string, owner: symbol) {
      const group = additional.get(nodeId);
      if (!group) return false;
      if (!group.delete(owner)) {
        if (owners.get(nodeId) !== owner) return false;
        const next = group.values().next().value;
        if (!next) return false;
        owners.set(nodeId, next);
        group.delete(next);
      }
      if (!group.size) additional.delete(nodeId);
      return true;
    },
  };
}
