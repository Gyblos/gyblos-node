import {
  parseRemoteAccessToken,
  parseRemotePublicUrl,
} from '@gyblos/desktop/remote-access-model';

import {
  PREVIEW,
  PREVIEW_REMOTE,
  PREVIEW_REMOTE_ACTION,
  PREVIEW_REMOTE_SETUP,
} from './constants';
import { requestObject as read } from './input';

export type PreviewRemoteState =
  (typeof PREVIEW_REMOTE)[keyof typeof PREVIEW_REMOTE];
export type PreviewRemoteStatus = {
  state: PreviewRemoteState;
  url: string | null;
  inFlight: number | null;
  ready: boolean;
  draining: boolean;
  configured: boolean;
};
export type PreviewRemoteAccess = {
  run(input: unknown): Promise<PreviewRemoteStatus>;
};

export function previewRemoteAccess(
  requested: string | null,
  setupRequested?: string | null,
): PreviewRemoteAccess {
  let state =
    Object.values(PREVIEW_REMOTE).find((value) => value === requested) ??
    PREVIEW_REMOTE.OFF;
  const setupImplied = [
    PREVIEW_REMOTE.STARTING,
    PREVIEW_REMOTE.ONLINE,
    PREVIEW_REMOTE.BINARY_MISSING,
  ].some((value) => value === state);
  let configured =
    setupRequested !== PREVIEW_REMOTE_SETUP.UNSET || setupImplied;
  let publicOrigin: string | null = null;
  let readyAt: number | null = null;
  const remoteUrl = () =>
    (publicOrigin ?? new URL(PREVIEW.remoteUrl).origin) + '/v1';
  const status = (): PreviewRemoteStatus => {
    if (readyAt !== null && Date.now() >= readyAt) {
      state = PREVIEW_REMOTE.ONLINE;
      readyAt = null;
    }
    return {
      state,
      url: state === PREVIEW_REMOTE.ONLINE ? remoteUrl() : null,
      inFlight: state === PREVIEW_REMOTE.ONLINE ? PREVIEW.remoteInFlight : null,
      ready: state === PREVIEW_REMOTE.ONLINE,
      draining: false,
      configured,
    };
  };
  return {
    run: async (input) => {
      const request = read(input);
      const action =
        typeof request.action === 'string' ? request.action : undefined;
      if (
        action !== undefined &&
        !Object.values(PREVIEW_REMOTE_ACTION).some((value) => value === action)
      )
        throw new Error('Invalid remote access request');
      const publicUrl = parseRemotePublicUrl(request.publicUrl);
      const token = parseRemoteAccessToken(request.token);
      if (
        (request.publicUrl !== undefined && !publicUrl) ||
        (request.token !== undefined && !token)
      )
        throw new Error('Invalid remote access request');
      const current = status().state;
      if (current === PREVIEW_REMOTE.BINARY_MISSING) return status();
      const starts =
        (action === PREVIEW_REMOTE_ACTION.ENABLE &&
          current === PREVIEW_REMOTE.OFF) ||
        (action === PREVIEW_REMOTE_ACTION.RETRY &&
          current === PREVIEW_REMOTE.ERROR);
      if (starts) {
        const carriesPair =
          request.publicUrl !== undefined && request.token !== undefined;
        if (!configured && !carriesPair) {
          state = PREVIEW_REMOTE.ERROR;
          readyAt = null;
        } else {
          configured = true;
          if (publicUrl) publicOrigin = publicUrl;
          state = PREVIEW_REMOTE.STARTING;
          readyAt = Date.now() + PREVIEW.remoteStartMs;
        }
      }
      if (action === PREVIEW_REMOTE_ACTION.DISABLE) {
        state = PREVIEW_REMOTE.OFF;
        readyAt = null;
      }
      if (
        action === PREVIEW_REMOTE_ACTION.COPY_URL &&
        current === PREVIEW_REMOTE.ONLINE
      )
        await navigator.clipboard.writeText(remoteUrl());
      return status();
    },
  };
}
