export const AUTH_BINDINGS = {
  CREDITS: 'AUTH_CREDITS',
  DB: 'AUTH_DB',
  LIMITER: 'AUTH_IP_LIMITER',
  NODE_LIMITER: 'AUTH_NODE_LIMITER',
  ACCOUNT_LIMITER: 'AUTH_ACCOUNT_LIMITER',
  CLIENT: 'AUTH_GITHUB_CLIENT_ID',
  KID: 'AUTH_KEY_ID',
  SIGNING_KEY: 'AUTH_SIGNING_KEY',
} as const;
export const AUTH_HTTP = {
  INVALID: 400,
  UNAUTHORIZED: 401,
  DENIED: 403,
  EXPIRED: 410,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
} as const;
const GITHUB_TIMEOUT_MS = 10_000;
const POLL_OVERHEAD_MS = 5_000;
export const AUTH_FLOW = {
  tokenBytes: 32,
  nonceBytes: 12,
  githubTimeoutMs: GITHUB_TIMEOUT_MS,
  pollLeaseMs: 2 * GITHUB_TIMEOUT_MS + POLL_OVERHEAD_MS,
  githubMaxBytes: 65_536,
  githubInterval: 5,
  slowdown: 5,
  throttleSeconds: 30,
  start: 'https://github.com/login/device/code',
  poll: 'https://github.com/login/oauth/access_token',
  profile: 'https://api.github.com/user',
} as const;
export const AUTH_DIAGNOSTIC = {
  UNAVAILABLE: 'BUYER_AUTH_UNAVAILABLE',
  THROTTLED: 'BUYER_AUTH_THROTTLED',
  CLEANUP: 'BUYER_AUTH_CLEANUP',
} as const;
export const AUTH_PHASE = {
  CONFIG: 'config',
  D1: 'd1',
  SIGNING: 'signing',
  GITHUB_START: 'github-start',
  GITHUB_POLL: 'github-poll',
  GITHUB_PROFILE: 'github-profile',
  CREDITS: 'credits',
  UNEXPECTED: 'unexpected',
} as const;
export type AuthPhase = (typeof AUTH_PHASE)[keyof typeof AUTH_PHASE];
export const GITHUB_DEVICE_ERRORS = [
  'unsupported_grant_type',
  'incorrect_client_credentials',
  'device_flow_disabled',
] as const;
export const AUTH_CAUSE = {
  STATUS_4XX: '4xx',
  STATUS_5XX: '5xx',
  RATE_LIMITED: '429',
  RESTRICTED: 'restricted',
  STATUS_OTHER: 'status',
  NETWORK: 'network',
  TIMEOUT: 'timeout',
  BODY: 'body',
  INVALID: 'invalid',
  ERROR: 'error',
  OTHER: 'other',
} as const;
export type AuthCause =
  | (typeof AUTH_CAUSE)[keyof typeof AUTH_CAUSE]
  | (typeof GITHUB_DEVICE_ERRORS)[number];
export const GITHUB_THROTTLE_CAUSES = [
  AUTH_CAUSE.RATE_LIMITED,
  AUTH_CAUSE.RESTRICTED,
  AUTH_CAUSE.STATUS_5XX,
  AUTH_CAUSE.TIMEOUT,
  AUTH_CAUSE.NETWORK,
] as const;
export const AUTH_STATUS_RANGE = {
  CLIENT_MIN: 400,
  SERVER_MIN: 500,
  SERVER_MAX: 600,
} as const;
