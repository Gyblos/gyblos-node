import { ROUTES } from '@gyblos/config';
import { keyObject } from '@gyblos/protocol/buyer-api-keys';

export const REMOTE_ACCESS = {
  CHANNEL: 'desktop:remote-access',
  MAX_URL: 256,
  MAX_HOST: 253,
  MAX_IN_FLIGHT: 65_535,
  MAX_HOST_LABEL: 63,
} as const;
export const REMOTE_ACCESS_ACTION = {
  STATUS: 'status',
  ENABLE: 'enable',
  DISABLE: 'disable',
  RETRY: 'retry',
  COPY_URL: 'copy-url',
} as const;
export type RemoteAccessAction =
  (typeof REMOTE_ACCESS_ACTION)[keyof typeof REMOTE_ACCESS_ACTION];
export const REMOTE_ACCESS_STATE = {
  OFF: 'off',
  STARTING: 'starting',
  ONLINE: 'online',
  ERROR: 'error',
  BINARY_MISSING: 'binary-missing',
} as const;
export type RemoteAccessStateName =
  (typeof REMOTE_ACCESS_STATE)[keyof typeof REMOTE_ACCESS_STATE];
export function isRemoteAccessLive(state: RemoteAccessStateName): boolean {
  return (
    state === REMOTE_ACCESS_STATE.STARTING ||
    state === REMOTE_ACCESS_STATE.ONLINE
  );
}
export interface RemoteAccessStatus {
  state: RemoteAccessStateName;
  url: string | null;
  inFlight: number | null;
  ready: boolean;
  draining: boolean;
}
function hostLabel(label: string) {
  return (
    label.length > 0 &&
    label.length <= REMOTE_ACCESS.MAX_HOST_LABEL &&
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)
  );
}
export function parseRemotePublicUrl(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > REMOTE_ACCESS.MAX_URL ||
    value.includes('?') ||
    value.includes('#')
  )
    throw new Error('Invalid remote access status');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid remote access status');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.hostname.length > REMOTE_ACCESS.MAX_HOST ||
    /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
    url.hostname.startsWith('[') ||
    url.hostname === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    /(?:^|\.)(local|lan|internal|invalid|test|example|home\.arpa)$/.test(
      url.hostname,
    ) ||
    !url.hostname.includes('.') ||
    !url.hostname.split('.').every(hostLabel) ||
    url.pathname !== ROUTES.agentBase ||
    url.href !== value
  )
    throw new Error('Invalid remote access status');
  return value;
}
export function parseRemoteAccessState(input: unknown): RemoteAccessStatus {
  const row = keyObject(input, [
    'state',
    'url',
    'inFlight',
    'ready',
    'draining',
  ]);
  const state = Object.values(REMOTE_ACCESS_STATE).find(
    (name) => name === row.state,
  );
  if (
    !state ||
    typeof row.ready !== 'boolean' ||
    typeof row.draining !== 'boolean'
  )
    throw new Error('Invalid remote access status');
  if (state !== REMOTE_ACCESS_STATE.ONLINE) {
    if (row.url !== null || row.inFlight !== null || row.ready || row.draining)
      throw new Error('Invalid remote access status');
    return {
      state,
      url: null,
      inFlight: null,
      ready: false,
      draining: false,
    };
  }
  if (
    row.inFlight !== null &&
    (typeof row.inFlight !== 'number' ||
      !Number.isSafeInteger(row.inFlight) ||
      row.inFlight < 0 ||
      row.inFlight > REMOTE_ACCESS.MAX_IN_FLIGHT)
  )
    throw new Error('Invalid remote access status');
  const url = parseRemotePublicUrl(row.url);
  if (!row.ready) throw new Error('Invalid remote access status');
  return {
    state,
    url,
    inFlight: row.inFlight as number | null,
    ready: row.ready,
    draining: row.draining,
  };
}
