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

export function startupRows(startedAt: number) {
  const seen = new Set<string>();
  return {
    plan(row: BatchPoolEntry, now: number, review: object | undefined) {
      const action = channelAction(row, now, review);
      const earlier =
        !review &&
        action === CHANNEL_ACTIONS.HOLD &&
        row.stored !== undefined &&
        row.stored.lastActivity < startedAt &&
        now - row.stored.lastActivity >= expiredCheckMs &&
        !seen.has(row.stored.snapshot.channelId);
      return earlier
        ? { action: channelAction(row, now, review, 0), idleMs: 0 }
        : { action, idleMs: undefined };
    },
    seen: (channelId: string) => seen.add(channelId),
  };
}
