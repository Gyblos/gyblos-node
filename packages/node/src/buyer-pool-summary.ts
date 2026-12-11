import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import type { BuyerChannelClose } from './buyer-channels';
import { bounded } from './buyer-operation';

interface SummaryResult {
  chargedAtomic: string;
  refundedAtomic: string;
}
interface SummaryHost {
  settle(
    signal: AbortSignal,
    closeMs?: number,
  ): Promise<SummaryResult | undefined>;
  reconcile(signal: AbortSignal): Promise<SummaryResult | undefined>;
}
interface SummaryPorts {
  inspect(): Promise<BatchPoolEntry[]>;
  pool(): Promise<BatchBuyerPool>;
  host(entry: BatchPoolEntry): SummaryHost;
  lifetime: AbortSignal;
  operationMs: number;
  closeMs: number;
}

export async function summarizePool(
  ports: SummaryPorts,
  signal: AbortSignal,
  close: boolean,
) {
  if ((await ports.inspect()).length === 0) return undefined;
  const pool = await ports.pool();
  let charged = 0n;
  let refunded = 0n;
  let complete = true;
  const entries = await pool.list();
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
    if (entry.stored?.notCreated) {
      await pool.resolve(entry.terms.sellerNodeId);
      continue;
    }
    try {
      overall.throwIfAborted();
      const host = ports.host(entry);
      const peer = AbortSignal.any([overall, AbortSignal.timeout(sliceMs)]);
      const result = await bounded(
        close ? host.settle(peer) : host.reconcile(peer),
        peer,
      );
      if (!result) {
        complete = false;
        continue;
      }
      await pool.resolve(entry.terms.sellerNodeId);
      charged += BigInt(result.chargedAtomic);
      refunded += BigInt(result.refundedAtomic);
    } catch {
      complete = false;
    }
  }
  return complete
    ? { chargedAtomic: String(charged), refundedAtomic: String(refunded) }
    : undefined;
}

export async function closeSeller(
  ports: SummaryPorts,
  nodeId: string,
  signal: AbortSignal,
): Promise<BuyerChannelClose> {
  const pool = await ports.pool();
  const entry = (await pool.list()).find(
    (row) => row.terms.sellerNodeId === nodeId,
  );
  const channelId = entry?.stored?.snapshot.channelId ?? '';
  if (!entry || channelId === '' || entry.stored?.notCreated)
    return sessionFail(SESSION_CODES.INVALID);
  if (entry.stored?.openingPending)
    return sessionFail(SESSION_CODES.OPENING_PENDING);
  if (entry.uncertain || entry.requestId !== null || entry.stored?.pending)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  const peer = AbortSignal.any([
    signal,
    ports.lifetime,
    AbortSignal.timeout(ports.closeMs + ports.operationMs),
  ]);
  let settled: SummaryResult | undefined;
  try {
    settled = await bounded(
      ports.host(entry).settle(peer, ports.closeMs),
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
}
