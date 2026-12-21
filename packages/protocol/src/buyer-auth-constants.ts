export const BUYER_AUTH_ROUTES = {
  CREDIT_STATUS: '/v1/credits/status',
  CREDIT_CLAIM: '/v1/credits/claim',
  START: '/v1/sessions/start',
  COMPLETE: '/v1/sessions/complete',
  REFRESH: '/v1/sessions/refresh',
  RPC: '/v1/sessions/rpc',
  LOGOUT: '/v1/sessions/logout',
} as const;
export const BUYER_NODE_PROOF_DOMAIN = 'gyblos/buyer-session-proof/v1\n';
export const BUYER_AUTH_STATUS = {
  PENDING: 'pending',
  AUTHORIZED: 'authorized',
} as const;
export const BUYER_AUTH_ERRORS = {
  INVALID: 'INVALID',
  UNAUTHORIZED: 'UNAUTHORIZED',
  DENIED: 'DENIED',
  EXPIRED: 'EXPIRED',
  RATE_LIMITED: 'RATE_LIMITED',
  UNAVAILABLE: 'UNAVAILABLE',
} as const;
export type BuyerAuthError =
  (typeof BUYER_AUTH_ERRORS)[keyof typeof BUYER_AUTH_ERRORS];
export const BUYER_AUTH_LIMITS = {
  msPerSecond: 1_000,
  signatureBytes: 64,
  signatureChars: 86,
  accessMs: 300_000,
  refreshMs: 2_592_000_000,
  maxBodyBytes: 4096,
  maxAccessChars: 1024,
  maxDeviceSeconds: 900,
  maxInterval: 900,
  verificationUri: 'https://github.com/login/device',
} as const;
export const BUYER_AUTH_TOKEN = {
  alg: 'EdDSA',
  typ: 'gyblos-buyer+jwt',
  aud: 'gyblos-inference',
  iss: 'gyblos-buyer-auth',
} as const;
export const BUYER_RPC_TOKEN = {
  alg: BUYER_AUTH_TOKEN.alg,
  typ: 'gyblos-rpc+jwt',
  aud: 'gyblos-rpc',
  iss: BUYER_AUTH_TOKEN.iss,
} as const;
export const BUYER_ACCOUNT_ID = /^[1-9][0-9]{0,19}$/u;
