// Per-peer and global request quotas per window; consumed quota survives reconnects and eviction.
// Only execution counts as a request; surrounding queries, receipts and session administration share
// concurrency limits but not inference quota, and retain their own bounded query admission.
import { TRANSPORT_LIMITS, type TransportLimits } from '@gyblos/config';

import { WINDOW_LAUNCH_FRAMES, type ConnectionFamily } from './constants';

interface PeerWindow {
  active: number;
  leases: number;
  quotaLeases: number; // Execution-only connections protect an allocated quota grant.
  reserved: number;
  // All connections, including mixed-session connections, share the same per-family cap.
  families: Map<ConnectionFamily, number>;
}
interface QueryWaiter {
  maximum?: number;
  signal: AbortSignal;
  finish(release?: () => void): void;
}

export function createPeerLimiter(
  now: () => number = Date.now,
  limits: TransportLimits = TRANSPORT_LIMITS,
) {
  const windows = new Map<string, PeerWindow>();
  // Only admitted work adds an entry, bounded by the global window budget.
  const requestCounts = new Map<string, number>();
  const paidCounts = new Map<string, number>();
  const windowFrames = new Map<string, number>();
  let totalFrames = 0;
  const waitingQueries = new Map<string, QueryWaiter>();
  let active = 0;
  let globalStarted = now();
  let globalRequests = 0;

  function remaining() {
    return (
      limits.globalRequestsPerWindow -
      globalRequests -
      [...windows.values()].reduce((sum, window) => sum + window.reserved, 0)
    );
  }

  function allowance(nodeId: string) {
    const requests = requestCounts.get(nodeId) ?? 0;
    const unpaid = requests - (paidCounts.get(nodeId) ?? 0);
    return Math.max(
      0,
      Math.min(
        limits.requestsPerWindow - unpaid,
        limits.paidRequestsPerWindow - requests,
      ),
    );
  }

  function refresh() {
    const time = now();
    if (time - globalStarted < limits.rateWindowMs) return;
    globalStarted = time;
    globalRequests = 0;
    requestCounts.clear();
    paidCounts.clear();
    windowFrames.clear();
    totalFrames = 0;
    for (const [peer, window] of windows) {
      window.reserved = 0;
      if (window.active === 0 && window.leases === 0) windows.delete(peer);
    }
    for (const window of windows.values())
      if (window.quotaLeases > 0)
        window.reserved = Math.min(limits.requestsPerWindow, remaining());
  }

  function windowFor(nodeId: string) {
    let window = windows.get(nodeId);
    if (!window) {
      if (windows.size >= limits.maxPeers) {
        const inactive = ([, peer]: [string, PeerWindow]) =>
          peer.active === 0 && peer.leases === 0;
        const oldest =
          [...windows].find(
            (entry) => inactive(entry) && entry[1].reserved === 0,
          ) ?? [...windows].find(inactive);
        if (!oldest) return undefined;
        // Eviction returns only unused quota; consumed debt has separate storage.
        windows.delete(oldest[0]);
      }
      window = {
        active: 0,
        leases: 0,
        quotaLeases: 0,
        reserved: 0,
        families: new Map(),
      };
    }
    windows.delete(nodeId);
    windows.set(nodeId, window);
    return window;
  }

  function reclaim(nodeId: string, needed: number) {
    for (const [peer, window] of windows) {
      const missing = needed - remaining();
      if (missing <= 0) break;
      if (peer === nodeId || window.active > 0 || window.quotaLeases > 0)
        continue;
      window.reserved -= Math.min(window.reserved, missing);
    }
  }

  function register(
    nodeId: string,
    family: ConnectionFamily,
    reserveQuota: boolean,
  ) {
    refresh();
    const allowed = allowance(nodeId);
    if (
      (reserveQuota && allowed === 0) ||
      (reserveQuota && globalRequests >= limits.globalRequestsPerWindow) ||
      (windows.get(nodeId)?.families.get(family) ?? 0) >=
        limits.maxPeerConnections
    )
      return undefined;
    const window = windowFor(nodeId);
    if (!window) return undefined;
    if (reserveQuota) {
      const needed = allowed - window.reserved;
      reclaim(nodeId, needed);
      const additional = Math.min(needed, remaining());
      if (window.reserved + additional <= 0) return undefined;
      window.reserved += additional;
      window.quotaLeases++;
    }
    window.leases++;
    window.families.set(family, (window.families.get(family) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      window.leases--;
      if (reserveQuota) window.quotaLeases--;
      const held = (window.families.get(family) ?? 1) - 1;
      if (held === 0) window.families.delete(family);
      else window.families.set(family, held);
      // Disconnected, inactive grace can be reclaimed by another admission.
      if (
        window.leases === 0 &&
        window.active === 0 &&
        !requestCounts.has(nodeId)
      )
        window.reserved = 0;
    };
  }

  function consume(nodeId: string, window: PeerWindow) {
    if (
      allowance(nodeId) === 0 ||
      globalRequests >= limits.globalRequestsPerWindow
    )
      return false;
    if (window.reserved === 0) {
      if (window.quotaLeases > 0) return false;
      reclaim(nodeId, 1);
      if (remaining() <= 0) return false;
    }
    requestCounts.set(nodeId, (requestCounts.get(nodeId) ?? 0) + 1);
    if (window.reserved > 0) window.reserved--;
    globalRequests++;
    return true;
  }

  function restore(nodeId: string) {
    refresh();
    const requests = requestCounts.get(nodeId) ?? 0;
    if (requests <= (paidCounts.get(nodeId) ?? 0)) return;
    if (requests === 1) requestCounts.delete(nodeId);
    else requestCounts.set(nodeId, requests - 1);
    globalRequests--;
    const window = windows.get(nodeId);
    if (window && window.quotaLeases > 0) window.reserved++;
  }

  function enterQuery(nodeId: string, maximum = limits.maxPeerConcurrent) {
    refresh();
    if (active >= limits.maxConcurrent) return undefined;
    const window = windowFor(nodeId);
    if (!window || window.active >= maximum) return undefined;
    window.active++;
    active++;
    return activeLease(window);
  }

  function drainQueries() {
    for (const [nodeId, waiter] of waitingQueries) {
      if (waiter.signal.aborted) waiter.finish();
      else {
        const release = enterQuery(nodeId, waiter.maximum);
        if (release) waiter.finish(release);
      }
    }
  }

  return {
    register: (nodeId: string, family: ConnectionFamily) =>
      register(nodeId, family, true),
    // A mixed session connection must remain reachable for recovery after execution quota is spent.
    registerQuery: (nodeId: string, family: ConnectionFamily) =>
      register(nodeId, family, false),
    windowFrame(nodeId: string, width: number) {
      refresh();
      const ceiling = Math.min(
        width + (paidCounts.get(nodeId) ?? 0),
        limits.paidRequestsPerWindow,
      );
      const count = windowFrames.get(nodeId) ?? 0;
      if (
        !windows.get(nodeId)?.active ||
        !Number.isSafeInteger(width) ||
        width < 2 ||
        count >= WINDOW_LAUNCH_FRAMES * ceiling ||
        totalFrames >= WINDOW_LAUNCH_FRAMES * limits.globalRequestsPerWindow
      )
        return undefined;
      windowFrames.set(nodeId, count + 1);
      totalFrames++;
      const period = globalStarted;
      let returned = false;
      return () => {
        if (period !== globalStarted || returned) return;
        returned = true;
        const used = windowFrames.get(nodeId)!;
        if (used === 1) windowFrames.delete(nodeId);
        else windowFrames.set(nodeId, used - 1);
        totalFrames--;
      };
    },
    delivered(nodeId: string) {
      refresh();
      const paid = paidCounts.get(nodeId) ?? 0;
      if (paid >= (requestCounts.get(nodeId) ?? 0)) return;
      paidCounts.set(nodeId, paid + 1);
      const window = windows.get(nodeId);
      if (
        window?.quotaLeases &&
        window.reserved < allowance(nodeId) &&
        remaining() > 0
      )
        window.reserved++;
    },
    limitedMs(nodeId: string) {
      refresh();
      return allowance(nodeId) === 0
        ? globalStarted + limits.rateWindowMs - now()
        : undefined;
    },
    // Charge a validated execution while its caller already owns the shared concurrency slot.
    consume(nodeId: string) {
      refresh();
      const window = windows.get(nodeId);
      return !!window && window.active > 0 && consume(nodeId, window);
    },
    restore,
    enter(nodeId: string) {
      refresh();
      if (
        active >= limits.maxConcurrent ||
        allowance(nodeId) === 0 ||
        globalRequests >= limits.globalRequestsPerWindow
      )
        return undefined;
      const window = windowFor(nodeId);
      if (!window || window.active >= limits.maxPeerConcurrent)
        return undefined;
      if (!consume(nodeId, window)) return undefined;
      window.active++;
      active++;
      return activeLease(window);
    },
    // A control query or receipt: one at a time per buyer within the same concurrency, outside the quota.
    enterQuery,
    // One cancellable handoff per peer, globally bounded by the existing active-work limit.
    // Waiting holds no active slot and consumes no inference allowance. The caller bounds its lifetime.
    async waitQuery(nodeId: string, signal: AbortSignal, maximum?: number) {
      if (signal.aborted) return undefined;
      const release = enterQuery(nodeId, maximum);
      if (release) return release;
      if (
        waitingQueries.has(nodeId) ||
        waitingQueries.size >= limits.maxConcurrent
      )
        return undefined;
      return new Promise<(() => void) | undefined>((resolve) => {
        const abort = () => finish();
        const finish = (release?: () => void) => {
          waitingQueries.delete(nodeId);
          signal.removeEventListener('abort', abort);
          resolve(release);
        };
        waitingQueries.set(nodeId, { signal, finish, maximum });
        signal.addEventListener('abort', abort, { once: true });
      });
    },
    // A control query or receipt call: outside the request quota and the generation slots, so a receipt
    // still finishing never refuses the buyer's next quote. Its own admission (ControlAdmission) bounds its
    // rate and concurrency per buyer and in total.
    enterControl() {
      refresh();
      return () => {};
    },
  };

  function activeLease(window: PeerWindow) {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      window.active--;
      drainQueries();
    };
  }
}
