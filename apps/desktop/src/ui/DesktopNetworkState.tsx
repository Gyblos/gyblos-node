import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import {
  createDesktopNetworkStore,
  type DesktopNetworkSnapshot,
  type DesktopNetworkStore,
} from '../network-selection';

const DesktopNetworkContext = createContext<DesktopNetworkStore | null>(null);
const UNAVAILABLE: DesktopNetworkSnapshot = { network: null, pending: false };
const noStore = () => () => undefined;

export function DesktopNetworkProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() =>
    createDesktopNetworkStore(window.desktopNetwork, () => location.reload()),
  );
  useEffect(() => {
    void store.load();
  }, [store]);
  return (
    <DesktopNetworkContext.Provider value={store}>
      {children}
    </DesktopNetworkContext.Provider>
  );
}
export function useDesktopNetwork() {
  const store = useContext(DesktopNetworkContext);
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noStore,
    store?.snapshot ?? (() => UNAVAILABLE),
  );
  return {
    ...snapshot,
    switchable: !!store?.switchable,
    select: store?.select ?? (async () => false),
  };
}
