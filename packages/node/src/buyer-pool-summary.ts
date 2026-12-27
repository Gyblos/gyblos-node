import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { BuyerChannelClose } from './buyer-channels';
import type { PoolTouch } from './buyer-pool-admission';
import { bounded, disposeWhenReady } from './operation';
import type { PoolState } from './session-pool-state';

export interface SummaryResult {
  chargedAtomic: string;
  refundedAtomic: string;
}
interface SummaryHost {
  settle(
    signal: AbortSignal,
    closeMs?: number,
    byOwner?: boolean,
  ): Promise<SummaryResult | undefined>;
  reconcile(signal: AbortSignal): Promise<SummaryResult | undefined>;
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

export async function summarizePool(
  ports: SummaryPorts,
  signal: AbortSignal,
  close: boolean,
  only?: string,
) {
  const retired = await ports.retiredTotals?.();
  if ((await ports.inspect()).length === 0) return retired;
  const pool = await ports.pool();
  let charged = BigInt(retired?.chargedAtomic ?? '0');
  let refunded = BigInt(retired?.refundedAtomic ?? '0');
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
      charged += BigInt(result.chargedAtomic);
      refunded += BigInt(result.refundedAtomic);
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
  return complete
    ? { chargedAtomic: String(charged), refundedAtomic: String(refunded) }
    : undefined;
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

export function closeSeller(
  ports: SummaryPorts,
  nodeId: string,
  signal: AbortSignal,
  byOwner = true,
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
        ports.host(entry).settle(peer, BATCH_SESSION_DEFAULTS.closeMs, byOwner),
        peer,
      );
    } catch {
      signal.throwIfAborted();
    }
    if (!settled) return { channelId };
    await pool.resolve(nodeId);
    return {
      channelId,
      settlement: {
        chargedAtomic: settled.chargedAtomic,
        refundedAtomic: settled.refundedAtomic,
      },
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
