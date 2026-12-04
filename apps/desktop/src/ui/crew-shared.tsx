import { useEffect, useState } from 'react';

import {
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessAction,
  type RemoteAccessStatus,
} from '../remote-access-model';
import { CopyField } from './Form';

declare global {
  interface Window {
    desktopRemoteAccess?: {
      run(input: unknown): Promise<RemoteAccessStatus>;
    };
  }
}
export const APP_MODE = {
  SOLO: 'solo',
  CREW: 'crew',
} as const;
export type AppMode = (typeof APP_MODE)[keyof typeof APP_MODE];
export const CREW_SECTION = {
  SHARING: 'sharing',
  KEYS: 'keys',
  USAGE: 'usage',
} as const;
export type CrewSection = (typeof CREW_SECTION)[keyof typeof CREW_SECTION];
export const CREW_REMOTE_COPY = {
  availability: 'Sharing stops when Gyblos closes or this computer sleeps.',
  spending:
    "Anyone with this URL and an API key can spend up to that key's limit.",
  privacy:
    'The dashboard shows request counts and spending per key — never what they ask or what they receive. The sharing computer and answering sellers can technically read traffic.',
};
export const CREW_REMOTE_POLL_MS = 1000;
export const CREW_COPIED_MS = 1200;
export function useRemoteAccess() {
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: RemoteAccessAction) => {
    const bridge = window.desktopRemoteAccess;
    if (!bridge) return null;
    setBusy(true);
    try {
      const next = await bridge.run({ action });
      setStatus(next);
      return next;
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run(REMOTE_ACCESS_ACTION.STATUS);
  }, []);
  const starting = status?.state === REMOTE_ACCESS_STATE.STARTING;
  useEffect(() => {
    if (!starting) return;
    const timer = window.setInterval(() => {
      void window.desktopRemoteAccess
        ?.run({ action: REMOTE_ACCESS_ACTION.STATUS })
        .then(setStatus);
    }, CREW_REMOTE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [starting]);
  return { status, busy, run };
}
export type RemoteController = ReturnType<typeof useRemoteAccess>;

export function RemoteUrlField({ remote }: { remote: RemoteController }) {
  return (
    <CopyField
      label="Public Base URL"
      id="crew-remote-url"
      value={remote.status?.url ?? ''}
      actionLabel="Copy public Base URL"
      disabled={!remote.status?.url}
      onCopy={() => void remote.run(REMOTE_ACCESS_ACTION.COPY_URL)}
    />
  );
}
