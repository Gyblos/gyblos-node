import type {
  BatchBuyerPool,
  BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';

import { bounded } from './buyer-operation';

interface SummaryResult {
  chargedAtomic: string;
  refundedAtomic: string;
}
interface SummaryHost {
  settle(signal: AbortSignal): Promise<SummaryResult | undefined>;
  reconcile(signal: AbortSignal): Promise<SummaryResult | undefined>;
}
interface SummaryPorts {
  inspect(): Promise<BatchPoolEntry[]>;
  pool(): Promise<BatchBuyerPool>;
  host(entry: BatchPoolEntry): SummaryHost;
  lifetime: AbortSignal;
  operationMs: number;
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
