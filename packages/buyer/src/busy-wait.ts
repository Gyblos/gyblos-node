import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import {
  parseBuyerRoutingPolicy,
  type BuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import {
  BUYER_SELECTION_CODES,
  FREE_BUYER,
  SELLER_FAILURES,
} from './constants';
import type { WaitAllowance } from './question-line';
import type { LocalSellerStats } from './selection-stats';
import {
  reportSellerFailure,
  type SellerFailure,
  type SellerFailureReporter,
} from './seller-failures';

export interface WaitNotices {
  sellerBusy?: ((busy: boolean) => void) | undefined;
  rest?: ((nodeIds: ReadonlySet<string>) => void) | undefined;
}
const LAPSED: ReadonlySet<SellerFailure['code']> = new Set([
  CONTROL_CODES.STALE,
  CONTROL_CODES.EXPIRED,
]);
const UNSERVED: ReadonlySet<SellerFailure['code']> = new Set([
  CONTROL_CODES.TOOLS,
  CONTROL_CODES.TOO_SLOW,
  BUYER_SELECTION_CODES.OPTIONS,
]);
interface BusyWaitClock {
  now?: () => number;
  random?: () => number;
  pause?: (ms: number, signal: AbortSignal) => Promise<unknown>;
  allowance?: WaitAllowance | undefined;
}

type WaitPolicy = Pick<BuyerRoutingPolicy, 'onBusy' | 'queueWaitMs'>;
class WaitedSellers {
  readonly nodeIds = new Set<string>();
  private pollMs: number = BUYER_ROUTING_DEFAULTS.queueFirstPollMs;
  private until: number;
  private end: number;
  private freeAt: number | undefined;
  private busy = false;
  private unreached = false;
  private heardAt = Number.NEGATIVE_INFINITY;
  private silent = 0;
  constructor(
    private readonly policy: WaitPolicy | undefined,
    readonly now: () => number,
    private readonly allowance: WaitAllowance | undefined,
    private readonly pause: (
      ms: number,
      signal: AbortSignal,
    ) => Promise<unknown>,
  ) {
    this.end =
      now() + FREE_BUYER.requestMs - BUYER_ROUTING_DEFAULTS.queueReserveMs;
    this.until = this.end;
  }
  get patient() {
    return !!this.policy && this.policy.onBusy !== BUYER_BUSY_POLICIES.REJECT;
  }
  get wereBusy() {
    return Number.isFinite(this.heardAt);
  }
  get saidBusy() {
    return this.wereBusy && !this.unreached;
  }
  private fits(at: number, end: number) {
    const left = this.allowance?.left() ?? Infinity;
    return at < end && at - this.now() < left;
  }
  get open() {
    if (this.freeAt !== undefined)
      return (
        this.patient && this.fits(Math.max(this.freeAt, this.now()), this.end)
      );
    const { queueSilentPolls } = BUYER_ROUTING_DEFAULTS;
    return (
      this.patient &&
      (this.busy ||
        (this.nodeIds.size > 0 && this.silent < queueSilentPolls)) &&
      this.fits(this.now() + this.pollMs, this.until)
    );
  }
  leaves(ms: number) {
    return this.fits(this.now() + ms, this.end);
  }
  heard(nodeId: string, unreached = false) {
    const now = this.now();
    this.unreached = unreached;
    if (this.policy?.onBusy === BUYER_BUSY_POLICIES.WAIT && !this.wereBusy)
      this.until = Math.min(this.until, now + this.policy.queueWaitMs);
    this.heardAt = now;
    this.busy = true;
    this.nodeIds.add(nodeId);
  }
  missed(nodeId: string) {
    if (this.now() - this.heardAt < BUYER_ROUTING_DEFAULTS.queueQuietMs)
      this.busy = true;
    this.nodeIds.add(nodeId);
  }
  extend(ms: number) {
    this.until += ms;
    this.end += ms;
  }
  limited(waitMs: number | undefined) {
    this.freeAt =
      waitMs === undefined
        ? undefined
        : this.now() +
          Math.max(waitMs, BUYER_ROUTING_DEFAULTS.queueFirstPollMs);
  }
  limitMs() {
    const { freeAt } = this;
    this.freeAt = undefined;
    return freeAt === undefined ? undefined : Math.max(0, freeAt - this.now());
  }
  async rest(ms: number, signal: AbortSignal) {
    const since = this.now();
    try {
      await this.pause(ms, signal);
    } catch (cause) {
      signal.throwIfAborted();
      throw cause;
    } finally {
      this.allowance?.spend(this.now() - since);
    }
  }
  nextPollMs(random: number) {
    const { queuePollMs, queuePollSpread } = BUYER_ROUTING_DEFAULTS;
    const ms = this.pollMs * (1 - queuePollSpread * random);
    this.pollMs = Math.min(this.pollMs * 2, queuePollMs);
    return ms;
  }
  asking() {
    this.silent = this.busy ? 0 : this.silent + 1;
    this.busy = false;
  }
}

type SellerPauses = Pick<WaitedSellers, 'now' | 'leaves' | 'rest'>;

function keptPages(now: () => number) {
  const pages = new Map<string, { at: number; page: Promise<unknown> }>();
  return <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const held = pages.get(key);
    if (held && now() - held.at < BUYER_ROUTING_DEFAULTS.queueIndexMs)
      return held.page as Promise<T>;
    const page = read();
    pages.set(key, { at: now(), page });
    page.catch(() => pages.delete(key));
    return page;
  };
}

type Codes = ReadonlyMap<string, SellerFailure['code']>;
const busyIn = (codes: Codes) =>
  new Set(
    [...codes.keys()].filter((id) => codes.get(id) === CONTROL_CODES.BUSY),
  );

export function busyWait(
  policy?: WaitPolicy,
  {
    now = () => performance.now(),
    random = Math.random,
    pause = (ms, signal) => delay(ms, undefined, { signal }),
    allowance,
  }: BusyWaitClock = {},
) {
  const sellers = new WaitedSellers(policy, now, allowance, pause);
  const pauses: SellerPauses = sellers;
  const kept = keptPages(now);
  const seen = new Map<string, number>();
  let latest: Codes = new Map();
  let last: { error: unknown } | undefined;
  return {
    open: () => sellers.open,
    pauses,
    mark: (nodeId: string, unreached = false) =>
      sellers.heard(nodeId, unreached),
    extend: (ms: number) => sellers.extend(ms),
    limited: (waitMs: number | undefined) => sellers.limited(waitMs),
    refusal: () => last,
    queuedFor: (nodeId: string) => last !== undefined && seen.has(nodeId),
    saw: (nodeId: string, since = 0) => (seen.get(nodeId) ?? -1) >= since,
    busyNow: () => busyIn(latest),
    awayNow: () => [...latest.values()].some((code) => !UNSERVED.has(code)),
    page: <T>(key: string, read: () => Promise<T>) =>
      last ? kept(key, read) : read(),
    watching(report: SellerFailureReporter | undefined, again = false) {
      const codes = new Map(again ? latest : []);
      latest = codes;
      return {
        onSellerFailure: (failure: SellerFailure) => {
          codes.set(failure.nodeId, failure.code);
          const busy = failure.code === CONTROL_CODES.BUSY;
          if (busy) seen.set(failure.nodeId, now());
          reportSellerFailure(report, failure);
        },
        unserved(
          stats: Map<string, LocalSellerStats>,
          before: ReadonlyMap<string, LocalSellerStats>,
        ) {
          if (!sellers.patient) return;
          for (const [nodeId, code] of codes)
            if (
              code === CONTROL_CODES.BUSY ||
              (LAPSED.has(code) && sellers.nodeIds.has(nodeId))
            )
              sellers.heard(nodeId);
            else if (code === SELLER_FAILURES.UNKNOWN) sellers.missed(nodeId);
          if (!sellers.open) return;
          for (const nodeId of sellers.nodeIds) {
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
      { sellerBusy, rest }: WaitNotices = {},
    ) {
      if (!sellers.open) return false;
      last = { error };
      const limitMs = sellers.limitMs();
      if (limitMs !== undefined) {
        await sellers.rest(limitMs, signal);
        return true;
      }
      sellers.asking();
      sellerBusy?.(sellers.saidBusy);
      rest?.(sellers.nodeIds);
      await sellers.rest(sellers.nextPollMs(random()), signal);
      return true;
    },
  };
}
export const patientWait = (
  { routing }: { routing?: BuyerRoutingPolicy },
  asked: { dispatch?: { allowance?: WaitAllowance } | undefined } | undefined,
) =>
  busyWait(parseBuyerRoutingPolicy(routing), {
    allowance: asked?.dispatch?.allowance,
  });

export function toldOnce(tell: (() => void) | undefined) {
  let told = false;
  return (busy: boolean) => {
    if (told || !busy) return;
    told = true;
    tell?.();
  };
}
