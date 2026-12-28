export const EVENT = {
  LOGIN: 'login_clicked',
  COPY: 'code_example_copied',
  TOPUP: 'topup_opened',
  EXTERNAL: 'external_inference_completed',
  CREDIT: 'topup_credited',
  SESSION: 'login_completed',
  SIGNUP: 'signup_completed',
  KEY: 'api_key_created',
  REVOKED: 'api_key_revoked',
} as const;
export const RESULT = {
  DISABLED: 'disabled',
  QUEUED: 'queued',
  INVALID: 'invalid',
  FULL: 'full',
} as const;
export const LIMIT = {
  batch: 20,
  bytes: 16384,
  capacity: 100,
  skew: 300000,
  timeout: 3000,
} as const;
export const VERSION = 1;
