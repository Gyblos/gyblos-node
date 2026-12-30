export const EVENT = {
  ARRIVAL: 'landing_arrived',
  RESPONSE: 'playground_response',
  VISIT: 'visit_linked',
  ACTION: 'console_action',
  PLAYED: 'playground_completed',
  ORDER: 'topup_created',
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
export const ACTION = {
  VISIT: 'visit',
  DASHBOARD: 'dashboard',
  SELECT: 'model_select',
  BASE: 'base_url_copy',
  KEY: 'key_copy',
  PLAY: 'playground_start',
  CONNECT: 'provider_connect',
  CLAIM: 'welcome_claim',
  CARD: 'card_select',
  USDC: 'usdc_select',
  SMALL: 'amount_under_10',
  MEDIUM: 'amount_10_to_49',
  LARGE: 'amount_50_plus',
} as const;
export const RESULT = {
  DISABLED: 'disabled',
  QUEUED: 'queued',
  INVALID: 'invalid',
  FULL: 'full',
} as const;
export const LIMIT = {
  batch: 20,
  facts: 64,
  bytes: 16384,
  capacity: 100,
  skew: 300000,
  timeout: 3000,
} as const;
export const VERSION = 1;
export const AUDIT = {
  day: 86_400_000,
  radix: 16,
  facts: [
    EVENT.SIGNUP,
    EVENT.KEY,
    EVENT.REVOKED,
    EVENT.ORDER,
    EVENT.CREDIT,
    EVENT.EXTERNAL,
    EVENT.PLAYED,
  ],
  groups: 8192,
  late: 3_600_000,
} as const;

export const LANDING = {
  view: 'view',
  click: 'click',
  withdraw: 'withdraw',
  prefix: '#gyblos-v1=',
  ttl: 300_000,
  bytes: 512,
} as const;
export const SOURCE = {
  none: 'none',
  search: 'search',
  github: 'github',
  social: 'social',
  ai: 'ai',
} as const;
export const CAMPAIGN = {
  none: 'none',
  english: 'launch-en',
  spanish: 'launch-es',
  journal: 'bitacora',
} as const;

export const CLIENT_OUTCOME = {
  complete: 'complete',
  empty: 'empty',
  interrupted: 'interrupted',
  failed: 'failed',
  cancelled: 'cancelled',
} as const;
export const CLIENT_LIMIT = {
  duration: 3_600_000,
  capacity: 256,
  percent: 100,
  p50: 50,
  p90: 90,
  p95: 95,
  p99: 99,
} as const;
