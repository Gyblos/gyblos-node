import { useEffect, useState, useSyncExternalStore } from 'react';

import { RECOVERY_LIMITS } from '../recovery-model';
import { createRecoveryStore } from '../recovery-store';

export function useRecovery() {
  const [store] = useState(() => createRecoveryStore(window.desktopRecovery));
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => {
    void store.refresh();
    const timer = setInterval(
      () => void store.refresh(),
      RECOVERY_LIMITS.pollMs,
    );
    return () => clearInterval(timer);
  }, [store]);
  return {
    ...snapshot,
    start: store.start,
    refresh: store.refresh,
    clearError: store.clearError,
  };
}
