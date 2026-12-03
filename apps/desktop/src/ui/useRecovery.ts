import { useEffect, useState, useSyncExternalStore } from 'react';

import { RECOVERY_LIMITS } from '../recovery-model';
import { createRecoveryStore } from '../recovery-store';
import { recoveryPolling } from '../recovery-view';

export function useRecovery() {
  const [store] = useState(() => createRecoveryStore(window.desktopRecovery));
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  const polling = recoveryPolling(snapshot.channels);
  useEffect(() => {
    void store.refresh();
    if (!polling) return;
    const timer = setInterval(
      () => void store.refresh(),
      RECOVERY_LIMITS.pollMs,
    );
    return () => clearInterval(timer);
  }, [store, polling]);
  return {
    ...snapshot,
    start: store.start,
    refresh: store.refresh,
    clearError: store.clearError,
  };
}
