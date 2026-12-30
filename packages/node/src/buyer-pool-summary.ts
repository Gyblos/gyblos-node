import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  sessionFail,
  settledAmounts,
  type SettledAmounts,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { BuyerChannelClose } from './buyer-channels';
import { remoteBusy } from './buyer-paid-error';
import type { PoolTouch } from './buyer-pool-admission';
import { bounded, disposeWhenReady, growingPause } from './operation';
import type { PoolState } from './session-pool-state';

export type SummaryResult = SettledAmounts;
interface SummaryHost {
  settle(
    signal: AbortSignal,
    closeMs?: number,
    byOwner?: boolean,
  ): Promise<SummaryResult | undefined>;
  reconcile(signal: AbortSignal): Promise<SummaryResult | undefined>;
  awaitClose(signal: AbortSignal): Promise<SummaryResult | undefined>;
  checkOpening(signal: AbortSignal): Promise<boolean>;
  recordLanded(): Promise<void>;
}
interface SummaryPorts {
  inspect(): Promise<BatchPoolEntry[]>;
  pool(): Promise<BatchBuyerPool>;
  host(entry: BatchPoolEntry): SummaryHost;
  touch: PoolTouch;
  lifetime: AbortSignal;
  operationMs: number;
  retiredTotals?(): Promise<SummaryResult | undefined>;
}

const plus = (total: string | null, next: string | null) =>
  total === null || next === null ? null : String(BigInt(total) + BigInt(next));
const returned = ({ refundLost, refundedAtomic }: SettledAmounts) =>
  refundLost ? '0' : refundedAtomic;
const added = (total: SettledAmounts, next: SettledAmounts) => {
  const refundedAtomic = plus(returned(total), returned(next));
  const refundLost =
    refundedAtomic === '0' ? (total.refundLost ?? next.refundLost) : undefined;
  return settledAmounts({
    chargedAtomic: String(
      BigInt(total.chargedAtomic) + BigInt(next.chargedAtomic),
    ),
    refundedAtomic: refundLost ? null : refundedAtomic,
    refundLost,
  });
};

export async function summarizePool(
  ports: SummaryPorts,
  signal: AbortSignal,
  close: boolean,
  only?: string,
) {
  const retired = await ports.retiredTotals?.();
  if ((await ports.inspect()).length === 0) return retired;
  const pool = await ports.pool();
  let total = retired ?? { chargedAtomic: '0', refundedAtomic: '0' };
  let complete = true;
  const counted: string[] = [];
  const entries = (await pool.list()).filter(
    (entry) => !only || entry.terms.sellerNodeId === only,
  );
  const overall = AbortSignal.any([
    signal,
    ports.lifetime,
    AbortSignal.timeout(ports.operationMs),
  ]);
  const sliceMs = Math.max(
    1,
    Math.floor(ports.operationMs / Math.max(1, entries.length)),
  );
  for (const entry of entries) {
    const sellerNodeId = entry.terms.sellerNodeId;
    const peer = AbortSignal.any([overall, AbortSignal.timeout(sliceMs)]);
    const visit = async () => {
      const current = (await pool.list()).find(
        (row) => row.terms.sellerNodeId === sellerNodeId,
      );
      if (!current) return;
      if (current.stored?.notCreated) {
        await pool.resolve(sellerNodeId);
        return;
      }
      overall.throwIfAborted();
      const host = ports.host(current);
      const result = await bounded(
        close ? host.settle(peer) : host.reconcile(peer),
        peer,
      );
      if (!result) {
        complete = false;
        return;
      }
      await pool.resolve(sellerNodeId);
      total = added(total, result);
      if (current.legacy) counted.push(sellerNodeId);
    };
    try {
      await ports.touch(sellerNodeId, visit, peer);
    } catch {
      complete = false;
    }
  }
  if (complete)
    for (const sellerNodeId of counted) {
      try {
        await ports.touch(
          sellerNodeId,
          () => pool.withdrawLegacy(sellerNodeId),
          overall,
        );
      } catch {
        complete = false;
        break;
      }
    }
  return complete ? total : undefined;
}

async function openingChecked(
  ports: SummaryPorts,
  entry: BatchPoolEntry,
  signal: AbortSignal,
) {
  const host = ports.host(entry);
  const window = AbortSignal.any([
    signal,
    ports.lifetime,
    AbortSignal.timeout(ports.operationMs),
  ]);
  try {
    if (await host.checkOpening(window)) await host.recordLanded();
  } catch {
    signal.throwIfAborted();
  }
}

async function landedClose(
  pool: BatchBuyerPool,
  host: SummaryHost,
  nodeId: string,
  signal: AbortSignal,
) {
  const backend = await pool.backend(nodeId);
  return (await backend.settledOnChain?.(signal))
    ? bounded(host.awaitClose(signal), signal)
    : undefined;
}

async function settleInTurn(
  host: SummaryHost,
  signal: AbortSignal,
  onTried?: (error?: unknown) => void,
) {
  const byOwner = onTried === undefined;
  const patience = byOwner
    ? signal
    : AbortSignal.any([
        signal,
        AbortSignal.timeout(BATCH_SESSION_DEFAULTS.idleCloseBusyMs),
      ]);
  const pause = growingPause(
    BATCH_SESSION_DEFAULTS.busyResendMs,
    BATCH_SESSION_DEFAULTS.busyResendMaxMs,
    patience,
  );
  for (;;)
    try {
      onTried?.();
      return await host.settle(signal, BATCH_SESSION_DEFAULTS.closeMs, byOwner);
    } catch (error) {
      onTried?.(error);
      if (!remoteBusy(error)) throw error;
      await pause().catch(() => {
        throw error;
      });
    }
}

export function closeSeller(
  ports: SummaryPorts,
  nodeId: string,
  signal: AbortSignal,
  onTried?: (error?: unknown) => void,
): Promise<BuyerChannelClose> {
  const close = async () => {
    const pool = await ports.pool();
    const listed = async () =>
      (await pool.list()).find((row) => row.terms.sellerNodeId === nodeId);
    let entry = await listed();
    if (entry?.stored?.openingPending && !entry.uncertain && !entry.requestId) {
      await openingChecked(ports, entry, signal);
      entry = await listed();
    }
    if (!entry)
      return (
        (await pool.retiredLegacy(nodeId)) ?? sessionFail(SESSION_CODES.INVALID)
      );
    const channelId = entry.stored?.snapshot.channelId ?? '';
    if (channelId === '' || entry.stored?.notCreated)
      return sessionFail(SESSION_CODES.INVALID);
    if (entry.stored?.openingPending)
      return sessionFail(SESSION_CODES.OPENING_PENDING);
    if (entry.uncertain || entry.requestId !== null || entry.stored?.pending)
      return sessionFail(SESSION_CODES.UNVERIFIED);
    const peer = AbortSignal.any([
      signal,
      ports.lifetime,
      AbortSignal.timeout(BATCH_SESSION_DEFAULTS.closeMs + ports.operationMs),
    ]);
    let settled: SummaryResult | undefined;
    try {
      settled = await bounded(
        settleInTurn(ports.host(entry), peer, onTried),
        peer,
      );
    } catch (error) {
      signal.throwIfAborted();
      onTried?.(error);
      settled = await landedClose(pool, ports.host(entry), nodeId, peer).catch(
        () => undefined,
      );
      signal.throwIfAborted();
    }
    if (!settled) return { channelId };
    await pool.resolve(nodeId);
    return {
      channelId,
      settlement: settledAmounts(settled),
    };
  };
  return ports.touch(nodeId, close, signal);
}

export async function closePool<Remote extends BatchDestination>(
  state: PoolState<Remote>,
) {
  state.reconciliation?.stop();
  state.lifetime.abort();
  await state.admission.drain();
  await Promise.allSettled(
    [...state.managers.values()].map((host) => host.close()),
  );
  await disposeWhenReady(state.pool);
}
