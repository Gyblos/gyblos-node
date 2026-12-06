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
  let configured = setupRequested !== PREVIEW_REMOTE_SETUP.UNSET;
  let readyAt: number | null = null;
  const status = (): PreviewRemoteStatus => {
    if (readyAt !== null && Date.now() >= readyAt) {
      state = PREVIEW_REMOTE.ONLINE;
      readyAt = null;
    }
    return {
      state,
      url: state === PREVIEW_REMOTE.ONLINE ? PREVIEW.remoteUrl : null,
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
      if (
        (request.publicUrl !== undefined &&
          !parseRemotePublicUrl(request.publicUrl)) ||
        (request.token !== undefined && !parseRemoteAccessToken(request.token))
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
        await navigator.clipboard.writeText(PREVIEW.remoteUrl);
      return status();
    },
  };
}
