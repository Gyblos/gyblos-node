import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { bounded } from './buyer-operation';
import type { createPoolAdmissions } from './buyer-pool-admission';
import { BUYER_EXPIRED_CHANNEL_DIAGNOSTICS } from './constants';

interface ExpiryPorts {
  inspect(): Promise<BatchPoolEntry[]>;
  admission: ReturnType<typeof createPoolAdmissions>;
  host(entry: BatchPoolEntry): {
    reconcile(signal: AbortSignal): Promise<unknown>;
  };
  resolve(nodeId: string): Promise<boolean>;
  now(): number;
  operationMs: number;
  diagnostics?: DiagnosticSink;
}

function expiredOpen(entry: BatchPoolEntry, now: number) {
  const stored = entry.stored;
  return (
    stored !== undefined &&
    !stored.notCreated &&
    !stored.pending &&
    !stored.openingPending &&
    stored.snapshot.state === SESSION_STATES.OPEN &&
    stored.snapshot.channelId !== '' &&
    entry.requestId === null &&
    !entry.uncertain &&
    now >= entry.terms.expiresAt
  );
}

async function returnOne(
  ports: ExpiryPorts,
  entry: BatchPoolEntry,
  signal: AbortSignal,
) {
  const id = entry.terms.sellerNodeId;
  let lease: ReturnType<ExpiryPorts['admission']['enter']>;
  try {
    lease = ports.admission.enter(id, '');
  } catch {
    return;
  }
  try {
    const peer = AbortSignal.any([
      signal,
      AbortSignal.timeout(ports.operationMs),
    ]);
    const settled = await bounded(ports.host(entry).reconcile(peer), peer);
    if (settled) await ports.admission.serial(() => ports.resolve(id));
  } catch {
    const { component, operation, phase, code } =
      BUYER_EXPIRED_CHANNEL_DIAGNOSTICS;
    createDiagnostics({
      component,
      operation,
      phases: [phase],
      codes: [code],
      sink: ports.diagnostics,
    })
      .start()
      .report({ phase, code });
  } finally {
    ports.admission.leave(id, lease);
  }
}

async function returnExpiredChannels(ports: ExpiryPorts, signal: AbortSignal) {
  const now = ports.now();
  for (const entry of await bounded(ports.inspect(), signal))
    if (expiredOpen(entry, now)) await returnOne(ports, entry, signal);
}
export function startExpiryCheck(ports: ExpiryPorts, lifetime: AbortSignal) {
  const run = (signal: AbortSignal) =>
    ports.admission.track(
      returnExpiredChannels(ports, AbortSignal.any([signal, lifetime])),
    );
  const timer = setInterval(() => {
    void run(lifetime).catch(() => undefined);
  }, BATCH_SESSION_DEFAULTS.expiredCheckMs);
  timer.unref();
  return { run, stop: () => clearInterval(timer) };
}
