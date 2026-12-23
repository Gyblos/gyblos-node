import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import {
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { FREE_BUYER, SELLER_FAILURES } from './constants';
import type { LocalSellerStats } from './selection-stats';
import {
  reportSellerFailure,
  type SellerFailure,
  type SellerFailureReporter,
} from './seller-failures';

export interface WaitNotices {
  sellerWait?: ((waiting: boolean) => void) | undefined;
  sellerBusy?: (() => void) | undefined;
}
const LAPSED: ReadonlySet<SellerFailure['code']> = new Set([
  CONTROL_CODES.STALE,
  CONTROL_CODES.EXPIRED,
]);
interface BusyWaitClock {
  now?: () => number;
  random?: () => number;
  pause?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

export function busyWait(
  policy?: Pick<BuyerRoutingPolicy, 'onBusy' | 'queueWaitMs'>,
  {
    now = () => performance.now(),
    random = Math.random,
    pause = (ms, signal) => delay(ms, undefined, { signal }),
  }: BusyWaitClock = {},
) {
  const { queueFirstPollMs, queuePollMs, queuePollSpread } =
    BUYER_ROUTING_DEFAULTS;
  const patient = policy && policy.onBusy !== BUYER_BUSY_POLICIES.REJECT;
  const pages = new Map<string, { at: number; page: Promise<unknown> }>();
  const waited = new Set<string>();
  const seen = new Set<string>();
  let until =
    now() + FREE_BUYER.requestMs - BUYER_ROUTING_DEFAULTS.queueReserveMs;
  let longestMs: number = queueFirstPollMs;
  let busy = false;
  let heardAt = Number.NEGATIVE_INFINITY;
  let silent = 0;
  let last: { error: unknown } | undefined;
  const open = () =>
    patient === true &&
    (busy ||
      (waited.size > 0 && silent < BUYER_ROUTING_DEFAULTS.queueSilentPolls)) &&
    now() + longestMs < until;
  const mark = (nodeId: string) => {
    if (policy?.onBusy === BUYER_BUSY_POLICIES.WAIT && !waited.size)
      until = Math.min(until, now() + policy.queueWaitMs);
    busy = true;
    waited.add(nodeId);
  };
  const heard = (nodeId: string) => {
    heardAt = now();
    mark(nodeId);
  };
  const missed = (nodeId: string) => {
    if (now() - heardAt < BUYER_ROUTING_DEFAULTS.queueQuietMs) mark(nodeId);
    else waited.add(nodeId);
  };
  return {
    open,
    mark: heard,
    refusal: () => last,
    saw: (nodeId: string) => seen.has(nodeId),
    page<T>(key: string, read: () => Promise<T>): Promise<T> {
      if (!last) return read();
      const held = pages.get(key);
      if (held && now() - held.at < BUYER_ROUTING_DEFAULTS.queueIndexMs)
        return held.page as Promise<T>;
      const page = read();
      pages.set(key, { at: now(), page });
      page.catch(() => pages.delete(key));
      return page;
    },
    watching(report: SellerFailureReporter | undefined) {
      const codes = new Map<string, SellerFailure['code']>();
      return {
        onSellerFailure: (failure: SellerFailure) => {
          codes.set(failure.nodeId, failure.code);
          if (failure.code === CONTROL_CODES.BUSY) seen.add(failure.nodeId);
          reportSellerFailure(report, failure);
        },
        unserved(
          stats: Map<string, LocalSellerStats>,
          before: ReadonlyMap<string, LocalSellerStats>,
        ) {
          if (!patient) return;
          for (const [nodeId, code] of codes)
            if (
              code === CONTROL_CODES.BUSY ||
              (LAPSED.has(code) && waited.has(nodeId))
            )
              heard(nodeId);
            else if (code === SELLER_FAILURES.UNKNOWN) missed(nodeId);
          if (!open()) return;
          for (const nodeId of waited) {
            const row = before.get(nodeId);
            if (row) stats.set(nodeId, row);
            else stats.delete(nodeId);
          }
        },
      };
    },
    async turn(
      error: unknown,
      signal: AbortSignal,
      { sellerWait, sellerBusy }: WaitNotices = {},
    ) {
      if (!open()) return false;
      last = { error };
      silent = busy ? 0 : silent + 1;
      busy = false;
      if (heardAt >= 0) sellerBusy?.();
      sellerWait?.(true);
      try {
        await pause(longestMs * (1 - queuePollSpread * random()), signal);
      } catch (cause) {
        signal.throwIfAborted();
        throw cause;
      } finally {
        sellerWait?.(false);
      }
      longestMs = Math.min(longestMs * 2, queuePollMs);
      return true;
    },
  };
}
export const patientWait = ({ routing }: { routing?: BuyerRoutingPolicy }) =>
  busyWait(parseBuyerRoutingPolicy(routing));

export function toldOnce(tell: (() => void) | undefined) {
  let told = false;
  return () => {
    if (told) return;
    told = true;
    tell?.();
  };
}
