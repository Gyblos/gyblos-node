import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { channelAction } from '@gyblos/core/channel-reconcile';
import { CHANNEL_ACTIONS } from '@gyblos/core/constants';
import {
  batchSessionTerminal,
  poolFundingPending,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionCode,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import { bounded } from './operation';
import { catalog, manager, type PoolState } from './session-pool-state';

function unproven(entry: BatchPoolEntry) {
  return (
    entry.uncertain ||
    entry.requestId !== null ||
    entry.stored?.pending === true
  );
}
async function recover<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  entry: BatchPoolEntry,
  signal: AbortSignal,
): Promise<SessionCode> {
  try {
    await bounded(manager(state, entry).unresolved(), signal);
    if (entry.legacy && !entry.stored?.pending)
      await bounded(manager(state, entry).reconcile(signal), signal);
  } catch (error) {
    if (
      error instanceof BatchChannelError &&
      error.code === SESSION_CODES.STATUS_UNKNOWN
    )
      return SESSION_CODES.STATUS_UNKNOWN;
  }
  return SESSION_CODES.UNVERIFIED;
}
async function settle<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
): Promise<boolean> {
  const { admission, options } = state;
  const revision = admission.revision();
  const blocked = (code?: SessionCode) => {
    admission.uncertain(id, code);
    return true;
  };
  const clear = () => {
    admission.clear(revision, id);
    return admission.isBlocked(id);
  };
  if (await options.unresolved()) return blocked();
  const known = await options.inspect();
  if (!known.some((entry) => entry.terms.sellerNodeId === id)) return clear();
  const pool = await catalog(state);
  const read = async () =>
    (await pool.list()).find((entry) => entry.terms.sellerNodeId === id);
  const entry = await read();
  if (!entry || admission.ownsRequest(entry.requestId, id)) return clear();
  const lease = admission.leases.get(id);
  if (lease?.registered && !lease.running) return blocked();
  if (batchSessionTerminal(entry.stored)) {
    await pool.resolve(id);
    return clear();
  }
  if (!unproven(entry)) return clear();
  if (lease?.requestId === entry.requestId) return admission.isBlocked(id);
  const signal = AbortSignal.any([
    state.lifetime.signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
  ]);
  const action = channelAction(entry, options.now());
  if (action === CHANNEL_ACTIONS.RELEASE)
    await bounded(admission.releaseEnded(id), signal);
  if (
    admission.touching(id) ||
    (entry.uncertain && action === CHANNEL_ACTIONS.RECOVER)
  )
    return blocked();
  return admission.recovery(id, async () => {
    const code = await recover(state, entry, signal);
    const resolved = await pool.resolve(id, entry.requestId ?? undefined);
    return !resolved || (await read())?.stored?.pending
      ? blocked(code)
      : clear();
  });
}
export function settleDoubt<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
): Promise<boolean> {
  return state.admission.settling(id, () => settle(state, id));
}
export async function settleDoubts<Remote extends BatchDestination>(
  state: PoolState<Remote>,
) {
  if (await state.options.unresolved()) return true;
  const entries = await state.options.inspect();
  const results = await Promise.all(
    entries.map((entry) => settleDoubt(state, entry.terms.sellerNodeId)),
  );
  return results.some(Boolean);
}
export async function doubtfulSellers<Remote extends BatchDestination>({
  admission,
  options,
}: PoolState<Remote>) {
  return (await options.inspect()).flatMap((entry) => {
    const id = entry.terms.sellerNodeId;
    return admission.isBlocked(id) ||
      entry.stored?.snapshot.state === SESSION_STATES.CLOSING ||
      (unproven(entry) &&
        !batchSessionTerminal(entry.stored) &&
        !admission.ownsRequest(entry.requestId, id))
      ? [id]
      : [];
  });
}
export async function checkDoubt<Remote extends BatchDestination>(
  state: PoolState<Remote>,
  id: string,
) {
  const { admission, options } = state;
  admission.check(id);
  if (await options.unresolved()) return sessionFail(admission.reason(id));
  if ((await options.inspect()).length === 0) return;
  const pool = await catalog(state);
  for (const entry of await pool.list()) {
    const seller = entry.terms.sellerNodeId;
    if (admission.ownsRequest(entry.requestId, seller)) continue;
    if (batchSessionTerminal(entry.stored)) await pool.resolve(seller);
    else if (seller === id && unproven(entry))
      return sessionFail(admission.reason(id));
  }
}
export function followDoubts<Remote extends BatchDestination>(
  state: PoolState<Remote>,
) {
  const followed = new Set<string>();
  const { signal } = state.lifetime;
  let started = false;
  async function follow(id: string) {
    let waitMs: number = BATCH_SESSION_DEFAULTS.doubtRetryMs;
    while (!signal.aborted) {
      if (!(await settleDoubt(state, id).catch(() => true))) return;
      await delay(waitMs, undefined, { signal, ref: false });
      waitMs = Math.min(waitMs * 2, BATCH_SESSION_DEFAULTS.doubtRetryMaxMs);
    }
  }
  const add = (id: string) => {
    if (!started || followed.has(id)) return;
    followed.add(id);
    void state.admission.track(
      follow(id)
        .catch(() => undefined)
        .finally(() => followed.delete(id)),
    );
  };
  return {
    add,
    async start() {
      started = true;
      for (const entry of await state.options.inspect())
        if (unproven(entry)) add(entry.terms.sellerNodeId);
    },
  };
}
export function checkBilling<Remote extends BatchDestination>(
  { admission, options }: PoolState<Remote>,
  revision: number,
  signal: AbortSignal,
) {
  return admission.serial(async () => {
    signal.throwIfAborted();
    const rows = await bounded(options.inspect(), signal);
    signal.throwIfAborted();
    if (rows.some((row) => unproven(row) || poolFundingPending(row)))
      return sessionFail(admission.reason());
    if (admission.isBlocked()) {
      if (await bounded(options.unresolved(), signal))
        return sessionFail(admission.reason());
      signal.throwIfAborted();
      if (options.keysBlocked && (await bounded(options.keysBlocked(), signal)))
        return sessionFail(admission.reason());
      signal.throwIfAborted();
      if (admission.idle()) admission.clear(revision);
    }
    admission.check();
  }, signal);
}
