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
  start: 'https://github.com/login/device/code',
  poll: 'https://github.com/login/oauth/access_token',
  profile: 'https://api.github.com/user',
} as const;
