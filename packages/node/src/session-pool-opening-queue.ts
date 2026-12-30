import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { ExpiredFundedQuoteError } from './buyer-opening-retry';
import type { PoolLease } from './buyer-pool-admission';

function draining(root: PoolLease) {
  return (
    root.finished &&
    !Array.from(root.children.values()).some((child) => !child.finished)
  );
}
export function occupiedSlots(root: PoolLease) {
  return root.children.size + (root.finished ? 0 : 1);
}
function waitForSlot(
  active: PoolLease,
  capacity: number,
  queueWhenFull: boolean,
) {
  if (!active.sent || draining(active)) return true;
  if (occupiedSlots(active) >= capacity) return queueWhenFull;
  let count = 0;
  for (const child of active.children.values())
    if (!child.sent && !child.finished) count++;
  return count >= BATCH_SESSION_DEFAULTS.maxPendingOperations / 2;
}
function deadline(expire: (reason: Error) => void, remaining?: number) {
  const { openMs } = BATCH_SESSION_DEFAULTS;
  if (remaining !== undefined && remaining <= openMs)
    return setTimeout(
      () => expire(new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED)),
      remaining,
    );
  return setTimeout(
    () => expire(new DOMException('Opening queue deadline', 'TimeoutError')),
    openMs,
  );
}
function queueLimit(window?: number) {
  const defaults = BATCH_SESSION_DEFAULTS;
  if (
    !window ||
    !Number.isSafeInteger(window) ||
    window > defaults.maxActiveRequests
  )
    return defaults.maxRequests;
  return Math.max(defaults.maxRequests, window - 1);
}
interface Waiter {
  admit(): boolean;
}

export function openingQueue(
  leases: ReadonlyMap<string, PoolLease>,
  enter: (id: string, request: string, width: number) => PoolLease,
) {
  const queues = new Map<string, Map<string, Waiter>>();
  let waiting = 0;
  function advance(id: string) {
    const queue = queues.get(id);
    if (!queue) return;
    for (const waiter of queue.values()) if (!waiter.admit()) break;
  }
  function acquire(
    id: string,
    request: string,
    signal: AbortSignal,
    expiresAt: number,
    now: () => number,
    width: () => number,
    proposedWindow?: number,
    queueWhenFull = false,
  ) {
    signal.throwIfAborted();
    const root = leases.get(id);
    const pending = queues.get(id);
    const current = width();
    const warm = !!root?.sent && current > 1;
    const waitAtCapacity = queueWhenFull && warm;
    if (!pending && (!root || !waitForSlot(root, current, waitAtCapacity)))
      return enter(id, request, current);
    if (
      (waitAtCapacity && current !== proposedWindow) ||
      waiting >= queueLimit(proposedWindow) ||
      root?.requestId === request ||
      root?.children.has(request) ||
      pending?.has(request)
    )
      return sessionFail(SESSION_CODES.BUSY);
    const queue = pending ?? new Map<string, Waiter>();
    queues.set(id, queue);
    waiting++;
    return new Promise<PoolLease>((resolve, reject) => {
      const timeout = deadline(expire, warm ? expiresAt - now() : undefined);
      function remove() {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        queue.delete(request);
        waiting--;
        if (!queue.size) queues.delete(id);
      }
      function abort() {
        remove();
        reject(signal.reason);
      }
      function expire(reason: Error) {
        remove();
        reject(signal.reason ?? reason);
      }
      queue.set(request, {
        admit() {
          const active = leases.get(id);
          const capacity = width();
          if (active && waitForSlot(active, capacity, true)) return false;
          remove();
          try {
            signal.throwIfAborted();
            if (now() >= expiresAt)
              throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
            resolve(enter(id, request, capacity));
          } catch (error) {
            reject(error);
          }
          return true;
        },
      });
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  return { acquire, advance };
}
