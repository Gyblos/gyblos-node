import { useCallback, useEffect, useState } from 'react';

import {
  parseRecoveryChannels,
  RECOVERY_LIMITS,
  RECOVERY_STATE,
  type RecoveryChannel,
} from '../recovery-model';

export function useRecovery() {
  const [channels, setChannels] = useState<RecoveryChannel[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    const rows = await window.desktopRecovery?.list().catch(() => null);
    const parsed = parseRecoveryChannels(rows);
    if (parsed) setChannels(parsed);
  }, []);
  const waiting = channels.some(
    (channel) => channel.state === RECOVERY_STATE.WAITING,
  );
  useEffect(() => {
    void refresh();
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), RECOVERY_LIMITS.pollMs);
    return () => clearInterval(timer);
  }, [refresh, waiting]);
  async function start(channelId: string, payer: string) {
    setBusy(channelId);
    setError('');
    const result = await window.desktopRecovery
      ?.start(channelId, payer)
      .catch(() => null);
    const [updated] = parseRecoveryChannels(result ? [result] : null) ?? [];
    if (updated)
      setChannels((rows) =>
        rows.map((row) => (row.channelId === channelId ? updated : row)),
      );
    else setError('Could not start recovery. Check its status and try again.');
    setBusy(null);
  }
  return { channels, busy, error, start, refresh };
}
