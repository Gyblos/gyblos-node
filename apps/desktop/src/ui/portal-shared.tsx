import { useEffect, useState } from 'react';

import { ROUTES } from '@gyblos/config';

import {
  isRemoteAccessLive,
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessAction,
  type RemoteAccessStatus,
} from '../remote-access-model';
import { USDC_API_ACTION, type UsdcApiState } from '../usdc-api-model';
import { BUTTON_VARIANT } from './constants';
import { CopyField } from './Form';
import { StatePanel } from './Management';
import { Button } from './UI';

declare global {
  interface Window {
    desktopRemoteAccess?: {
      run(input: unknown): Promise<RemoteAccessStatus>;
    };
  }
}
export const APP_MODE = {
  SOLO: 'solo',
  PORTAL: 'portal',
} as const;
export type AppMode = (typeof APP_MODE)[keyof typeof APP_MODE];
export const PORTAL_SECTION = {
  SHARING: 'sharing',
  KEYS: 'keys',
  USAGE: 'usage',
} as const;
export type PortalSection =
  (typeof PORTAL_SECTION)[keyof typeof PORTAL_SECTION];
export const PORTAL_REMOTE_COPY = {
  availability: 'Sharing stops when Gyblos closes or this computer sleeps.',
  spending:
    "Anyone with this URL and an API key can spend up to that key's limit.",
  privacy:
    'The dashboard shows request counts and spending per key — never what they ask or what they receive. This computer and answering sellers can technically read traffic. Cloudflare ends the encrypted connection before it reaches this computer, so it can technically see this traffic too, including the API keys people send.',
};
export const PORTAL_REMOTE_POLL_MS = 1000;
export const PORTAL_COPIED_MS = 1200;
export function useRemoteAccess() {
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: RemoteAccessAction, setup?: RemoteSetupInput) => {
    const bridge = window.desktopRemoteAccess;
    if (!bridge) return null;
    setBusy(true);
    try {
      const request = setup ? { action, ...setup } : { action };
      const next = await bridge.run(request);
      setStatus(next);
      return next;
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void run(REMOTE_ACCESS_ACTION.STATUS);
  }, []);
  const live = !!status && isRemoteAccessLive(status.state);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      void window.desktopRemoteAccess
        ?.run({ action: REMOTE_ACCESS_ACTION.STATUS })
        .then(setStatus);
    }, PORTAL_REMOTE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [live]);
  return { status, busy, run };
}
export type RemoteController = ReturnType<typeof useRemoteAccess>;
export type RemoteSetupInput = { publicUrl?: string; token?: string };

export function RemoteUrlField({ remote }: { remote: RemoteController }) {
  return (
    <CopyField
      label="Public Base URL"
      id="portal-remote-url"
      value={remote.status?.url ? remote.status.url + ROUTES.agentBase : ''}
      actionLabel="Copy public Base URL"
      disabled={!remote.status?.url}
      onCopy={() => void remote.run(REMOTE_ACCESS_ACTION.COPY_URL)}
    />
  );
}

export function PortalReviewPanel({
  run,
  totals,
}: {
  run: (input: unknown) => Promise<UsdcApiState | null>;
  totals?: boolean;
}) {
  const review = () =>
    void run({ action: USDC_API_ACTION.CHECK_PAYMENTS }).then(() => {});
  return (
    <StatePanel
      title="Spending needs review"
      description={
        totals
          ? 'Resolve the pending operation before trusting these totals.'
          : 'Resolve the pending operation to use your keys.'
      }
      action={
        <Button variant={BUTTON_VARIANT.TONAL} onClick={review}>
          Review payments
        </Button>
      }
    />
  );
}
