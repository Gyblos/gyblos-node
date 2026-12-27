import { useSyncExternalStore } from 'react';

import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

const DEVELOPER_KEY = 'gyblos-developer-mode';
const ON = 'on';
const listeners = new Set<() => void>();
let current: boolean | undefined;

function readSaved() {
  try {
    return localStorage.getItem(DEVELOPER_KEY) === ON;
  } catch {
    return false;
  }
}

function developerMode() {
  current ??= readSaved();
  return current;
}

export function setDeveloperMode(on: boolean) {
  current = on;
  try {
    if (on) localStorage.setItem(DEVELOPER_KEY, ON);
    else localStorage.removeItem(DEVELOPER_KEY);
  } catch {
    current = on;
  } finally {
    listeners.forEach((listener) => listener());
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDeveloperMode() {
  return useSyncExternalStore(subscribe, developerMode, () => false);
}

export function networkSelectorVisible(
  developer: boolean,
  network: SolanaNetwork | null,
) {
  return developer || network === SOLANA_NETWORKS.DEVNET;
}
