import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type {
  BatchPoolEntry,
  BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { bounded } from './buyer-operation';
import type { createPoolAdmissions } from './buyer-pool-admission';
import { BUYER_EXPIRED_CHANNEL_DIAGNOSTICS } from './constants';

export interface ExpiryOptions {
  inspect(): Promise<BatchPoolEntry[]>;
  now(): number;
  diagnostics?: DiagnosticSink;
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
  resolve(nodeId: string): Promise<boolean>;
  operationMs: number;
}

type ExpiryCatalog = typeof BUYER_EXPIRED_CHANNEL_DIAGNOSTICS;
interface ExpiryFailure {
  phase: ExpiryCatalog['phases'][keyof ExpiryCatalog['phases']];
  code: ExpiryCatalog['codes'][keyof ExpiryCatalog['codes']];
}

const closeRequested = (entry: BatchPoolEntry) =>
  entry.stored?.snapshot.state === SESSION_STATES.CLOSING;

function expiredOpen(entry: BatchPoolEntry, now: number) {
  const stored = entry.stored;
  return (
    stored !== undefined &&
    !stored.notCreated &&
    !stored.pending &&
    !stored.openingPending &&
    (stored.snapshot.state === SESSION_STATES.OPEN ||
      stored.snapshot.state === SESSION_STATES.CLOSING) &&
    stored.snapshot.channelId !== '' &&
    entry.requestId === null &&
    !entry.uncertain &&
    (closeRequested(entry) || now >= entry.terms.expiresAt)
  );
}

async function returnOne(
  ports: ExpiryPorts,
  entry: BatchPoolEntry,
  signal: AbortSignal,
  waits: Map<string, number>,
) {
  const id = entry.terms.sellerNodeId;
  const { phases, codes } = BUYER_EXPIRED_CHANNEL_DIAGNOSTICS;
  let failure: ExpiryFailure = {
    phase: phases.RECONCILE,
    code: codes.RECONCILE_FAILED,
  };
  try {
    const current = (await ports.options.inspect()).find(
      (row) => row.terms.sellerNodeId === id,
    );
    if (!current || !expiredOpen(current, ports.options.now())) return;
    if (
      current.stored?.snapshot.state === SESSION_STATES.OPEN &&
      (await ports
        .host(current)
        .reconcile(
          AbortSignal.any([signal, AbortSignal.timeout(ports.operationMs)]),
        ))
    ) {
      await ports.admission.serial(() => ports.resolve(id));
      return;
    }
    const now = ports.options.now();
    if (
      !ports.options.withdrawExpired ||
      now < (waits.get(id) ?? 0) ||
      (!closeRequested(current) &&
        now <
          current.terms.expiresAt +
            BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs)
    )
      return;
    failure = { phase: phases.WITHDRAW, code: codes.WITHDRAW_FAILED };
    const cached = ports.managers.get(id);
    ports.managers.delete(id);
    await cached?.close();
    const result = await ports.options.withdrawExpired(
      current,
      AbortSignal.any([
        signal,
        AbortSignal.timeout(BATCH_SESSION_DEFAULTS.openMs),
      ]),
    );
    if (result?.retryAfterSeconds)
      waits.set(
        id,
        now +
          result.retryAfterSeconds *
            BATCH_SESSION_DEFAULTS.millisecondsPerSecond,
      );
    if (result?.settlement)
      await ports.admission.serial(() => ports.resolve(id));
  } catch {
    createDiagnostics({
      component: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.component,
      operation: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.operation,
      phases: Object.values(phases),
      codes: Object.values(codes),
      sink: ports.options.diagnostics,
    })
      .start()
      .report(failure);
  }
}

async function returnExpiredChannels(
  ports: ExpiryPorts,
  signal: AbortSignal,
  waits: Map<string, number>,
) {
  const now = ports.options.now();
  for (const entry of await bounded(ports.options.inspect(), signal))
    if (expiredOpen(entry, now))
      await ports.admission.expire(entry.terms.sellerNodeId, () =>
        returnOne(ports, entry, signal, waits),
      );
}
export function startExpiryCheck(ports: ExpiryPorts, lifetime: AbortSignal) {
  const waits = new Map<string, number>();
  const run = (signal: AbortSignal) =>
    ports.admission.track(
      returnExpiredChannels(ports, AbortSignal.any([signal, lifetime]), waits),
    );
  const timer = setInterval(() => {
    void run(lifetime).catch(() => undefined);
  }, BATCH_SESSION_DEFAULTS.expiredCheckMs);
  timer.unref();
  return { run, stop: () => clearInterval(timer) };
}
