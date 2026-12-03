import { PREVIEW, PREVIEW_REMOTE, PREVIEW_REMOTE_ACTION } from './constants';
import { requestObject as read } from './input';

export type PreviewRemoteState =
  (typeof PREVIEW_REMOTE)[keyof typeof PREVIEW_REMOTE];
export type PreviewRemoteStatus = {
  state: PreviewRemoteState;
  url: string | null;
  inFlight: number | null;
  ready: boolean;
  draining: boolean;
};
export type PreviewRemoteAccess = {
  run(input: unknown): Promise<PreviewRemoteStatus>;
};

export function previewRemoteAccess(
  requested: string | null,
): PreviewRemoteAccess {
  let state =
    Object.values(PREVIEW_REMOTE).find((value) => value === requested) ??
    PREVIEW_REMOTE.OFF;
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
    };
  };
  return {
    run: async (input) => {
      const { action } = read(input);
      const current = status().state;
      if (current === PREVIEW_REMOTE.BINARY_MISSING) return status();
      if (
        (action === PREVIEW_REMOTE_ACTION.ENABLE &&
          current === PREVIEW_REMOTE.OFF) ||
        (action === PREVIEW_REMOTE_ACTION.RETRY &&
          current === PREVIEW_REMOTE.ERROR)
      ) {
        state = PREVIEW_REMOTE.STARTING;
        readyAt = Date.now() + PREVIEW.remoteStartMs;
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
