import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { channelAction } from '@gyblos/core/channel-reconcile';
import { CHANNEL_ACTIONS } from '@gyblos/core/constants';
import type {
  BatchPoolEntry,
  BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';

const { expiredCheckMs, millisecondsPerSecond, startupSpacingMs } =
  BATCH_SESSION_DEFAULTS;

export type PassTimers = ReturnType<typeof passTimers>;

export function passTimers(run: () => void) {
  const regular = setInterval(run, expiredCheckMs).unref();
  let early: ReturnType<typeof setTimeout> | undefined;
  const after = (delayMs: number) => {
    early ??= setTimeout(() => {
      early = undefined;
      run();
    }, delayMs).unref();
  };
  return {
    startup: () => after(startupSpacingMs),
    settling(result: BatchRecoveryResult | undefined) {
      const delayMs = (result?.retryAfterSeconds ?? 0) * millisecondsPerSecond;
      if (delayMs > 0 && delayMs < expiredCheckMs) after(delayMs);
    },
    stop: () => {
      clearInterval(regular);
      clearTimeout(early);
    },
  };
}

export function startupRows() {
  let unseen: Set<string> | undefined;
  return {
    begin(entries: readonly BatchPoolEntry[]) {
      unseen ??= new Set(
        entries.flatMap((row) => row.stored?.snapshot.channelId || []),
      );
    },
    plan(row: BatchPoolEntry, now: number, review: object | undefined) {
      const action = channelAction(row, now, review);
      const idleMs =
        !review &&
        action === CHANNEL_ACTIONS.HOLD &&
        unseen?.has(row.stored?.snapshot.channelId ?? '')
          ? 0
          : undefined;
      return idleMs === undefined
        ? { action, idleMs }
        : { action: channelAction(row, now, review, idleMs), idleMs };
    },
    seen: (channelId: string) => unseen?.delete(channelId),
  };
}
