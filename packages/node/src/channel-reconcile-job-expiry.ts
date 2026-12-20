import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { channelAction } from '@gyblos/core/channel-reconcile';
import { CHANNEL_ACTIONS, type ChannelAction } from '@gyblos/core/constants';
import type {
  BatchPoolEntry,
  BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import type { createPoolAdmissions } from './buyer-pool-admission';
import { BUYER_EXPIRED_CHANNEL_DIAGNOSTICS } from './constants';
import { bounded } from './operation';

export interface ExpiryOptions {
  inspect(): Promise<BatchPoolEntry[]>;
  now(): number;
  diagnostics?: DiagnosticSink;
  keysBlocked?(): Promise<boolean>;
  probeOpening?(row: BatchPoolEntry, signal: AbortSignal): Promise<boolean>;
  retired?(channelId: string): boolean;
  withdrawExpired?(
    entry: BatchPoolEntry,
    signal: AbortSignal,
  ): Promise<BatchRecoveryResult | undefined>;
}
interface ExpiryPorts {
  options: ExpiryOptions;
  admission: ReturnType<typeof createPoolAdmissions>;
  managers: Map<string, { close(): Promise<void> }>;
  host(entry: BatchPoolEntry): {
    reconcile(signal: AbortSignal): Promise<unknown>;
  };
  resolve(entry: BatchPoolEntry, signal: AbortSignal): Promise<boolean>;
  operationMs: number;
}

type ExpiryCatalog = typeof BUYER_EXPIRED_CHANNEL_DIAGNOSTICS;
interface ExpiryFailure {
  phase: ExpiryCatalog['phases'][keyof ExpiryCatalog['phases']];
  code: ExpiryCatalog['codes'][keyof ExpiryCatalog['codes']];
}

function reportFailure(ports: ExpiryPorts, failure: ExpiryFailure) {
  createDiagnostics({
    component: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.component,
    operation: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.operation,
    phases: Object.values(BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.phases),
    codes: Object.values(BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.codes),
    sink: ports.options.diagnostics,
  })
    .start()
    .report(failure);
}

async function reconcileSeller(
  ports: ExpiryPorts,
  current: BatchPoolEntry,
  signal: AbortSignal,
) {
  const host = ports.host(current);
  try {
    return await host.reconcile(
      AbortSignal.any([signal, AbortSignal.timeout(ports.operationMs)]),
    );
  } catch (error) {
    if (signal.aborted) throw error;
    reportFailure(ports, {
      phase: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.phases.RECONCILE,
      code: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.codes.RECONCILE_FAILED,
    });
    return undefined;
  }
}

async function probe(
  ports: ExpiryPorts,
  row: BatchPoolEntry,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (
    ports.options.probeOpening &&
    (await bounded(ports.options.probeOpening(row, signal), signal))
  )
    return true;
  signal.throwIfAborted();
  const after = (await bounded(ports.options.inspect(), signal)).find(
    (item) => item.terms.sellerNodeId === row.terms.sellerNodeId,
  );
  if (
    !after?.stored ||
    after.stored.snapshot.channelId !== row.stored?.snapshot.channelId ||
    (!after.stored.openingReturned && !after.stored.notCreated)
  )
    return false;
  signal.throwIfAborted();
  return ports.resolve(row, signal);
}

async function reconcileRow(
  ports: ExpiryPorts,
  entry: BatchPoolEntry,
  action: ChannelAction,
  signal: AbortSignal,
  eligible: () => void,
  review: boolean,
) {
  const id = entry.terms.sellerNodeId;
  const { phases, codes } = BUYER_EXPIRED_CHANNEL_DIAGNOSTICS;
  let failure: ExpiryFailure = {
    phase: phases.RECONCILE,
    code: codes.RECONCILE_FAILED,
  };
  try {
    signal.throwIfAborted();
    const current = (await bounded(ports.options.inspect(), signal)).find(
      (row) => row.terms.sellerNodeId === id,
    );
    signal.throwIfAborted();
    if (
      !current ||
      !current.stored ||
      current.stored.snapshot.channelId !== entry.stored?.snapshot.channelId ||
      ports.options.retired?.(current.stored.snapshot.channelId)
    )
      return undefined;
    if (channelAction(current, ports.options.now(), review) !== action)
      return undefined;
    eligible();
    if (action === CHANNEL_ACTIONS.PROBE)
      return await probe(ports, current, signal);
    if (action === CHANNEL_ACTIONS.CREDIT)
      return await ports.resolve(current, signal);
    if (
      current.stored.snapshot.state === SESSION_STATES.OPEN &&
      (await reconcileSeller(ports, current, signal))
    )
      return await ports.admission.serial(() => ports.resolve(current, signal));
    signal.throwIfAborted();
    if (action !== CHANNEL_ACTIONS.RECOVER || !ports.options.withdrawExpired)
      return false;
    failure = { phase: phases.WITHDRAW, code: codes.WITHDRAW_FAILED };
    const cached = ports.managers.get(id);
    ports.managers.delete(id);
    await cached?.close();
    signal.throwIfAborted();
    const recovery = AbortSignal.any([
      signal,
      AbortSignal.timeout(BATCH_SESSION_DEFAULTS.openMs),
    ]);
    const result = await ports.options.withdrawExpired(current, recovery);
    recovery.throwIfAborted();
    if (result?.settlement)
      return await ports.admission.serial(() => ports.resolve(current, signal));
    return !result?.failure;
  } catch {
    reportFailure(ports, failure);
    return false;
  }
}

interface Retry {
  channelId: string;
  action: ChannelAction;
  until: number;
  intervals: number;
}

function nextRetry(
  entry: BatchPoolEntry,
  action: ChannelAction,
  now: number,
  started: number,
  previous?: Retry,
) {
  const intervals = Math.min(
    (previous?.intervals ?? 1) * 2,
    BATCH_SESSION_DEFAULTS.reconciliationBackoffIntervals,
  );
  const until = now + intervals * BATCH_SESSION_DEFAULTS.expiredCheckMs;
  return {
    channelId: entry.stored!.snapshot.channelId,
    action,
    intervals,
    until:
      action === CHANNEL_ACTIONS.OBSERVE && started < entry.terms.expiresAt
        ? Math.min(until, entry.terms.expiresAt)
        : until,
  };
}

function selectedForPass(
  action: ChannelAction,
  seller: string,
  openingFor?: string,
) {
  if (openingFor === undefined) return action !== CHANNEL_ACTIONS.HOLD;
  return (
    seller !== openingFor &&
    (action === CHANNEL_ACTIONS.PROBE || action === CHANNEL_ACTIONS.CREDIT)
  );
}

function reviewDeadline(signal: AbortSignal) {
  return AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.openingProbeMs),
  ]);
}
function createPass(ports: ExpiryPorts) {
  const retries = new Map<string, Retry>();
  const { options, admission } = ports;
  let next = 0;
  let nextReview = 0;
  let running = false;
  return async function pass(
    signal: AbortSignal,
    openingFor?: string,
    review?: { seller?: string },
  ) {
    if (running) return false;
    running = true;
    let released = false;
    let cursor = review ? nextReview : next;
    const budget =
      openingFor === undefined && !review ? signal : reviewDeadline(signal);
    try {
      budget.throwIfAborted();
      const entries = await bounded(options.inspect(), budget);
      const live = new Set(entries.map((row) => row.terms.sellerNodeId));
      for (const id of retries.keys()) if (!live.has(id)) retries.delete(id);
      let remaining = BATCH_SESSION_DEFAULTS.reconciliationRows;
      for (let i = 0; i < entries.length && remaining > 0; i++, cursor++) {
        if (budget.aborted) break;
        cursor %= entries.length;
        const entry = entries[cursor]!;
        const id = entry.terms.sellerNodeId;
        if (review?.seller !== undefined && review.seller !== id) continue;
        const action = channelAction(entry, options.now(), !!review);
        if (!entry.stored || !selectedForPass(action, id, openingFor)) continue;
        const channelId = entry.stored.snapshot.channelId;
        const prior = retries.get(id);
        const retry =
          prior?.channelId === channelId && prior.action === action
            ? prior
            : undefined;
        if (!review && retry && options.now() < retry.until) continue;
        if (
          options.keysBlocked &&
          (await bounded(options.keysBlocked(), budget))
        )
          break;
        if (budget.aborted) break;
        await admission.expire(id, async () => {
          const started = options.now();
          const result = await reconcileRow(
            ports,
            entry,
            action,
            budget,
            () => {
              remaining--;
            },
            !!review,
          );
          if (review) return;
          if (result !== false) {
            retries.delete(id);
            released ||= result === true;
          } else if (!budget.aborted)
            retries.set(
              id,
              nextRetry(entry, action, options.now(), started, retry),
            );
        });
      }
      if (review) budget.throwIfAborted();
      return released;
    } catch (error) {
      if (review || !budget.aborted || signal.aborted) throw error;
      return released;
    } finally {
      if (!review) next = cursor;
      else if (review.seller === undefined) nextReview = cursor;
      running = false;
    }
  };
}

export function startChannelReconciliation(
  ports: ExpiryPorts,
  lifetime: AbortSignal,
) {
  const pass = createPass(ports);
  const run = (signal: AbortSignal, openingFor?: string) =>
    ports.admission.track(
      pass(AbortSignal.any([signal, lifetime]), openingFor),
    );
  const timer = setInterval(() => {
    void run(lifetime).catch(() => {
      if (!lifetime.aborted)
        reportFailure(ports, {
          phase: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.phases.RECONCILE,
          code: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.codes.RECONCILE_FAILED,
        });
    });
  }, BATCH_SESSION_DEFAULTS.expiredCheckMs);
  timer.unref();
  return {
    async run(signal: AbortSignal) {
      await run(signal);
    },
    reconcileNow: async (seller: string | undefined, signal: AbortSignal) => {
      await ports.admission.track(
        pass(AbortSignal.any([signal, lifetime]), undefined, { seller }),
      );
    },
    forIdleRelease: (signal: AbortSignal, seller: string) =>
      run(signal, seller),
    stop: () => clearInterval(timer),
  };
}
