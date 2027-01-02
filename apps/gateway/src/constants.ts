import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

export const PROVIDERS = {
  GYBLOS: 'gyblos',
  MANAGED: 'managed',
  OPENROUTER: 'openrouter',
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
} as const;
export const FUNDING = {
  FREE: 'free',
  WELCOME: 'welcome',
  CREDITS: 'credits',
  EXTERNAL: 'byok',
} as const;
export type Funding = (typeof FUNDING)[keyof typeof FUNDING];
export const WORKSPACE_HEADER = 'x-gyblos-workspace';
export const PROVIDER_URLS = {
  [PROVIDERS.OPENROUTER]: 'https://openrouter.ai/api/v1/chat/completions',
  [PROVIDERS.OPENAI]: 'https://api.openai.com/v1/chat/completions',
  [PROVIDERS.ANTHROPIC]: 'https://api.anthropic.com/v1/chat/completions',
} as const;
export type External = keyof typeof PROVIDER_URLS;
export type Provider = (typeof PROVIDERS)[keyof typeof PROVIDERS];
export const LIMITS = {
  body: 512 * 1024,
  answer: 4 * 1024 * 1024,
  console: 8192,
  tokens: 4096,
  defaultTokens: 512,
  secret: 32,
  iv: 12,
  accountDaily: 250,
  keyDaily: 100,
  keys: 16,
  modelLen: 128,
  fragment: 1024 * 1024,
  session: 604800,
  day: 86400000,
  week: 7,
  month: 30,
  cohortDays: 90,
  second: 1000,
  prefix: 'gyb_',
  preview: 4,
  name: 48,
  connectionKeyMin: 12,
  connectionKeyMax: 1024,
  deviceExpires: BUYER_AUTH_LIMITS.maxDeviceSeconds,
  parallel: 2,
  cliTimeout: 225000,
  controlTimeout: 30000,
  metadataTimeout: 15000,
  loginWindow: 60000,
  loginStarts: 4,
  loginPoll: 2500,
  maxActiveDevices: 3,
  history: 80,
} as const;
export const PATHS = {
  chat: '/v1/chat/completions',
  messages: '/v1/messages',
  responses: '/v1/responses',
  models: '/v1/models',
  bridge: '/internal/host',
  root: '/api/console',
  auth: '/api/auth',
  login: '/api/auth/device',
  signout: '/api/auth/sign-out',
  device: '/api/console/device',
  consent: '/api/console/analytics/consent',
  events: '/api/console/analytics/events',
  github: '/api/console/github',
  githubCallback: '/api/auth/github/callback',
  summary: '/api/console/summary',
  credits: '/api/console/credits',
  topups: '/api/console/topups',
  checkTopup: '/api/console/topups/check',
  stripe: '/webhooks/stripe',
  keys: '/api/console/keys',
  connect: '/api/console/connections',
  trial: '/api/console/trial',
  play: '/api/console/chat',
  availability: '/api/console/models',
  health: '/health',
  apiHealth: '/v1/health',
} as const;
export const HOST = {
  cacheMs: 30000,
  grantCap: 100000,
  zero: '0',
  disabled: 'disabled',
} as const;
export const COMMANDS = {
  START: 'start',
  POLL: 'poll',
  MODELS: 'models',
  CHAT: 'chat',
  TRIAL: 'trial',
  CLAIM: 'claim',
  RECEIPT: 'receipt',
} as const;
export type Command = (typeof COMMANDS)[keyof typeof COMMANDS];
export const DIAGNOSTICS = {
  component: 'gateway',
  operation: 'buyer',
  code: 'GATEWAY_FAILURE',
  phase: {
    STARTUP: 'startup',
    LINK: 'link',
    REQUEST: 'request',
    CLOSE: 'close',
  },
} as const;
export const BUS = {
  BUYER: 'buyer',
  CONNECT: '/connect',
  CALL: '/call/',
  CATALOG: '/catalog',
  catalogReaders: 256,
  PING: 'ping',
  PONG: 'pong',
  ACCOUNT: 'x-gyblos-account',
  CAPACITY: 'x-gyblos-capacity',
  MASK_SCOPES: 'x-gyblos-mask-scopes',
  maskVersion: '1',
  BINDING: 'x-gyblos-binding',
  COMMAND: 'x-gyblos-command',
  fields: { request: 4, head: 4, chunk: 3, control: 2 },
  OPEN: 1,
  CLOSE: 1000,
  RESET: 1011,
  heartbeat: 24000,
  reconnect: 4000,
  highWater: 8 * 1024 * 1024,
  chunkBytes: 64 * 1024,
  approvedBytes: LIMITS.answer + LIMITS.console,
  maxActive: 16,
} as const;
export const WIRE = {
  REQUEST: 'request',
  HEAD: 'head',
  CHUNK: 'chunk',
  END: 'end',
  CANCEL: 'cancel',
  FAIL: 'fail',
} as const;
export const RESULT = {
  RUNNING: 'running',
  OK: 'ok',
  ERROR: 'error',
  INTERRUPTED: 'interrupted',
  CANCELLED: 'cancelled',
} as const;
export type Outcome = (typeof RESULT)[keyof typeof RESULT];
export const STATUS = {
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  EMPTY: 204,
  FOUND: 302,
  BAD: 400,
  AUTH: 401,
  FUNDS: 402,
  FORBIDDEN: 403,
  MISSING: 404,
  CONFLICT: 409,
  SIZE: 413,
  UNSUPPORTED: 415,
  UNPROCESSABLE: 422,
  BUSY: 429,
  SERVER: 500,
  PROVIDER: 502,
  DOWN: 503,
  TIMEOUT: 504,
  UPGRADE: 101,
} as const;
export const ERRORS = {
  CONFIG: 'configuration_error',
  BAD: 'invalid_request',
  AUTH: 'authentication_required',
  DENIED: 'access_denied',
  MISSING: 'not_found',
  TOO_LARGE: 'request_too_large',
  RATE: 'limit_reached',
  SELLER_LIMIT: 'seller_token_limit',
  PROVIDER_RATE: 'provider_rate_limited',
  UNAVAILABLE: 'buyer_unavailable',
  MODEL: 'model_unavailable',
  CREDIT: 'insufficient_credits',
  REVIEW: 'payment_pending_review',
  DUPLICATE: 'duplicate_request',
  LIMIT: 'spend_limit_exceeded',
  CARD_LIMIT: 'card_limit_reached',
  PROVIDER: 'provider_refused',
  KEY: 'invalid_api_key',
  FAILED: 'request_failed',
  EXPIRED: 'sign_in_expired',
  CONSENT: 'consent_changed',
  UPSTREAM: 'upstream_interrupted',
  LOGIN: 'buyer_login_required',
} as const;
export type Failure = (typeof ERRORS)[keyof typeof ERRORS];
export const PLAYGROUND = 'playground';
export const DEVICE_COOKIE = 'gyblos_device';
const GITHUB_ISSUER = 'https://github.com/login/oauth';
export const GITHUB_WEB = {
  issuer: GITHUB_ISSUER,
  authorize: GITHUB_ISSUER + '/authorize',
  exchange: GITHUB_ISSUER + '/access_token',
  profile: 'https://api.github.com/user',
  failure: '/?github=failed',
  name: 'github',
} as const;
export const DEVICE_URL = BUYER_AUTH_LIMITS.verificationUri;
export const SSE = 'text/event-stream';
export const SSE_KEEPALIVE = ': keep-alive\n\n';
export const JSON_TYPE = 'application/json';
export const COMPLETION_PREFIX = 'chatcmpl-';
export const TOKEN_PREFIX = 'Bearer ';
export const MESSAGES_KEY = 'x-api-key';
export const RESPONSE_STOP = 'invalid_prompt';
export const CONSENT_HEADER = 'x-gyblos-consent-revision';
export const CONSOLE_HEADER = 'x-gyblos-console';
export const UPGRADE = 'websocket';
export const METHODS = { CARD: 'card', USDC: 'usdc' } as const;
export type Method = (typeof METHODS)[keyof typeof METHODS];
export const CREDIT_EVENT = {
  TOPUP: 'topup',
  HOLD: 'hold',
  CAPTURE: 'capture',
  RELEASE: 'release',
} as const;
export const MANAGED_RATES_HEADER = 'x-gyblos-reviewed-rates';
export const MANAGED_LIMIT_HEADER = 'x-gyblos-max-charge-micros';
export const MANAGED_ACCOUNT_PREFIX = 'managed-';
export const SHARED_PREFIX = 'free-';
export const SHARED = {
  enabled: '1',
  existing: 'existing',
  invited: 'invited',
  ownerPrefix: 'public-',
  maxSlots: 8,
  maxModels: 32,
} as const;
export const CREDITS = {
  enabled: '1',
  minCents: 100,
  maxCents: 10_000,
  centsPerDollar: 100,
  microsPerCent: 10_000,
  digits: 6,
  ordersPerDay: 20,
  newCardCents: 2000,
  newDays: 30,
  checkoutLife: 3_600_000,
  checkoutStart: 1_740_000,
  millis: 1000,
  history: 30,
  checkBatch: 4,
  checkDelay: 60_000,
  cardOrigin: 'https://checkout.stripe.com',
  currency: 'usd',
  webhookBytes: 128 * 1024,
  referenceBytes: 32,
  signatures: 5,
  clockTolerance: 120,
  maxEncodedInstruction: 24,
  checkedAccounts: 5,
  transferAccounts: 4,
} as const;
export const STRIPE_EVENTS = {
  completed: 'checkout.session.completed',
  paid: 'checkout.session.async_payment_succeeded',
  failed: 'checkout.session.async_payment_failed',
  expired: 'checkout.session.expired',
  refund: 'charge.refunded',
  dispute: 'charge.dispute.created',
} as const;
export const SOLANA_CHECK = {
  GENESIS: 'getGenesisHash',
  SIGNATURES: 'getSignaturesForAddress',
  TX: 'getTransaction',
  VERSION: '2.0',
} as const;
export const MANAGED_TRANSPORT = { NATIVE: 'native', HTTPS: 'https' } as const;
export const MANAGED_POLICY = {
  maxPenalty: 2,
  maxSellers: 64,
  maxModels: 128,
  maxNativeParallel: 16,
  maxParallel: 200,
  maxKey: 128,
  affinityHeader: 'x-gyblos-session',
  idempotency: 'idempotency-key',
  nextCheck: 60000,
  recoverPerSweep: 12,
} as const;

export const OBSERVATION = {
  enabled: '1',
  version: 1,
  scale: 1000,
  hour: 3600000,
  small: 100,
  groups: 25,
  page: 512,
  models: 'models',
  refusal: 'refusal',
  bounds: [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 30000, 60000],
  ranks: [50, 90, 95, 99],
} as const;

export const PRODUCT = {
  enabled: '1',
  cookie: '__Host-gyblos-stats',
  web: '__Host-gyblos-web-journey',
  device: '__Host-gyblos-device-journey',
  cron: '*/5 * * * *',
  retention: LIMITS.day * LIMITS.month,
  flow: LIMITS.deviceExpires * LIMITS.second,
  pages: 16,
  resume: 'analytics-drain-v1',
  overlap: 10 * LIMITS.loginWindow,
  erase: 16,
  small: 10,
  large: 50,
} as const;
export const REPORT_MINIMUM = 10;
export const ANALYSIS = {
  other: 'other',
  failed: 'failed',
  expired: 'expired',
  retention: LIMITS.cohortDays * LIMITS.day,
  fast: 1000,
  slow: 3000,
  p50: 50,
  p95: 95,
  percent: 100,
  mondayOffset: 3,
  cap: 64,
  maxModels: 128,
  maxAuditRows: 2048,
  evidenceTimeout: 500,
  maxAge: 3600000,
} as const;

export const ACTIVITY = {
  saved: 'byok_saved',
  saveFailed: 'byok_save_failed',
  removed: 'byok_removed',
  removeFailed: 'byok_remove_failed',
  disabled: 'claim_disabled',
  granted: 'claim_granted',
  existing: 'claim_existing',
  returned: 'claim_returned',
  expired: 'claim_expired',
  full: 'claim_full',
  young: 'claim_young',
  other: 'claim_other',
  unavailable: 'claim_unavailable',
  login: 'claim_login',
} as const;
export type Activity = (typeof ACTIVITY)[keyof typeof ACTIVITY];
export const LOGIN_EXIT = {
  declined: 'declined',
  cancelled: 'cancelled',
  expired: ANALYSIS.expired,
  denied: 'denied',
  failed: ANALYSIS.failed,
} as const;

export const REVIEW_REASON = { refund: 'refund', dispute: 'dispute' } as const;
