import { PORTAL_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';
import { keyObject } from '@gyblos/protocol/buyer-api-keys';

export const REMOTE_ACCESS = {
  CHANNEL: 'desktop:remote-access',
  MAX_PUBLIC_URL: 2048,
  MAX_TOKEN: PORTAL_TUNNEL_SIDECAR.MAX_TOKEN,
  MAX_HOST_LABEL: 63,
  START_MS: 180_000,
} as const;
export const REMOTE_ACCESS_STATE = {
  OFF: 'off',
  STARTING: 'starting',
  ONLINE: 'online',
  ERROR: 'error',
  BINARY_MISSING: 'binary-missing',
} as const;
export type RemoteAccessState =
  (typeof REMOTE_ACCESS_STATE)[keyof typeof REMOTE_ACCESS_STATE];
export function isRemoteAccessLive(state: RemoteAccessState): boolean {
  return (
    state === REMOTE_ACCESS_STATE.STARTING ||
    state === REMOTE_ACCESS_STATE.ONLINE
  );
}
export const REMOTE_ACCESS_ACTION = {
  STATUS: 'status',
  ENABLE: 'enable',
  DISABLE: 'disable',
  RETRY: 'retry',
  COPY_URL: 'copy-url',
  OPEN_GUIDE: 'open-guide',
} as const;
export type RemoteAccessAction =
  (typeof REMOTE_ACCESS_ACTION)[keyof typeof REMOTE_ACCESS_ACTION];
export interface RemoteAccessStatus {
  state: RemoteAccessState;
  url: string | null;
  inFlight: number | null;
  ready: boolean;
  draining: boolean;
  configured: boolean;
}
export interface RemoteAccessRequest {
  action: RemoteAccessAction;
  publicUrl?: string;
  token?: string;
}
export function parseRemotePublicUrl(raw: unknown) {
  if (
    typeof raw !== 'string' ||
    !raw ||
    raw.length > REMOTE_ACCESS.MAX_PUBLIC_URL
  )
    return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol === 'https:' &&
      raw === url.origin &&
      url.hostname.includes('.') &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
      !url.hostname.startsWith('[') &&
      url.hostname !== 'localhost' &&
      !url.hostname.endsWith('.localhost') &&
      !/(?:^|\.)(local|lan|internal|invalid|test|example|home\.arpa)$/.test(
        url.hostname,
      ) &&
      url.hostname
        .split('.')
        .every(
          (label) =>
            /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) &&
            label.length <= REMOTE_ACCESS.MAX_HOST_LABEL,
        )
    )
      return raw;
  } catch {}
  return undefined;
}
export function parseRemoteAccessToken(raw: unknown) {
  return typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= REMOTE_ACCESS.MAX_TOKEN &&
    PORTAL_TUNNEL_SIDECAR.TOKEN_PATTERN.test(raw)
    ? raw
    : undefined;
}
export function parseRemoteAccessStatus(input: unknown): RemoteAccessStatus {
  const row = keyObject(input, [
    'state',
    'url',
    'inFlight',
    'ready',
    'draining',
    'configured',
  ]);
  if (
    !Object.values(REMOTE_ACCESS_STATE).some((state) => state === row.state) ||
    typeof row.ready !== 'boolean' ||
    typeof row.draining !== 'boolean' ||
    typeof row.configured !== 'boolean' ||
    (row.inFlight !== null &&
      (typeof row.inFlight !== 'number' ||
        !Number.isSafeInteger(row.inFlight) ||
        row.inFlight < 0))
  )
    throw new Error('Invalid remote access status');
  if (row.url !== null && !parseRemotePublicUrl(row.url))
    throw new Error('Invalid remote access status');
  if (
    row.state === REMOTE_ACCESS_STATE.ONLINE &&
    ((row.ready === true && typeof row.url !== 'string') ||
      (row.ready === false && row.url !== null))
  )
    throw new Error('Invalid remote access status');
  if (
    row.state !== REMOTE_ACCESS_STATE.ONLINE &&
    (row.url !== null || row.ready !== false)
  )
    throw new Error('Invalid remote access status');
  return {
    state: row.state as RemoteAccessState,
    url: row.url,
    inFlight: row.inFlight,
    ready: row.ready,
    draining: row.draining,
    configured: row.configured,
  };
}
export function parseRemoteAccessRequest(input: unknown): RemoteAccessRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Invalid remote access request');
  const row = Object.fromEntries(Object.entries(input));
  const keys = Object.keys(row);
  if (
    keys.some((key) => !['action', 'publicUrl', 'token'].includes(key)) ||
    !Object.values(REMOTE_ACCESS_ACTION).some((action) => action === row.action)
  )
    throw new Error('Invalid remote access request');
  const setup =
    row.action === REMOTE_ACCESS_ACTION.ENABLE ||
    row.action === REMOTE_ACCESS_ACTION.RETRY;
  if (
    (!setup && (row.publicUrl !== undefined || row.token !== undefined)) ||
    (row.publicUrl !== undefined && !parseRemotePublicUrl(row.publicUrl)) ||
    (row.token !== undefined && !parseRemoteAccessToken(row.token))
  )
    throw new Error('Invalid remote access request');
  return {
    action: row.action as RemoteAccessAction,
    ...(row.publicUrl !== undefined
      ? { publicUrl: row.publicUrl as string }
      : {}),
    ...(row.token !== undefined ? { token: row.token as string } : {}),
  };
}
