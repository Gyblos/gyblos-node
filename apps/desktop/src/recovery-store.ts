import { parseRecoveryChannels, type RecoveryChannel } from './recovery-model';
import { RECOVERY_ERRORS, recoveryStarted } from './recovery-view';

export interface RecoverySnapshot {
  channels: readonly RecoveryChannel[];
  busy: string | null;
  errors: Readonly<Partial<Record<string, string>>>;
}
export type RecoveryStore = ReturnType<typeof createRecoveryStore>;

export function createRecoveryStore(bridge: Window['desktopRecovery']) {
  const listeners = new Set<() => void>();
  let snapshot: RecoverySnapshot = { channels: [], busy: null, errors: {} };
  const publish = (next: Partial<RecoverySnapshot>) => {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  };
  const withError = (channelId: string, error?: string) => ({
    ...Object.fromEntries(
      Object.entries(snapshot.errors).filter(([id]) => id !== channelId),
    ),
    ...(error && { [channelId]: error }),
  });
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    async refresh() {
      const channels = parseRecoveryChannels(
        await bridge?.list().catch(() => null),
      );
      if (channels) publish({ channels });
    },
    clearError(channelId: string) {
      if (snapshot.errors[channelId]) publish({ errors: withError(channelId) });
    },
    async start(channelId: string, payer: string) {
      if (snapshot.busy) return;
      publish({ busy: channelId, errors: withError(channelId) });
      const result = await bridge?.start(channelId, payer).catch(() => null);
      const [updated] = parseRecoveryChannels(result ? [result] : null) ?? [];
      publish({
        busy: null,
        channels: updated
          ? snapshot.channels.map((row) =>
              row.channelId === channelId ? updated : row,
            )
          : snapshot.channels,
        errors: withError(
          channelId,
          !updated
            ? RECOVERY_ERRORS.START_FAILED
            : recoveryStarted(updated)
              ? undefined
              : RECOVERY_ERRORS.NOT_STARTED,
        ),
      });
    },
  };
}
