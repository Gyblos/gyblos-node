export const PROVIDERS = {
  GYBLOS: 'gyblos',
  OPENROUTER: 'openrouter',
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
} as const;
export const FUNDING = {
  FREE: 'free',
  WELCOME: 'welcome',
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
  month: 30,
  second: 1000,
  prefix: 'gyb_',
  preview: 4,
  name: 48,
  connectionKeyMin: 12,
  connectionKeyMax: 1024,
  deviceExpires: 900,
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
  models: '/v1/models',
  bridge: '/internal/host',
  root: '/api/console',
  auth: '/api/auth',
  login: '/api/auth/device',
  signout: '/api/auth/sign-out',
  device: '/api/console/device',
  summary: '/api/console/summary',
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
  PING: 'ping',
  PONG: 'pong',
  ACCOUNT: 'x-gyblos-account',
  OPEN: 1,
  CLOSE: 1000,
  RESET: 1011,
  heartbeat: 24000,
  reconnect: 4000,
  highWater: 8 * 1024 * 1024,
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
  BAD: 400,
  AUTH: 401,
  FUNDS: 402,
  FORBIDDEN: 403,
  MISSING: 404,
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
  PROVIDER: 'provider_refused',
  KEY: 'invalid_api_key',
  FAILED: 'request_failed',
  EXPIRED: 'sign_in_expired',
  UPSTREAM: 'upstream_interrupted',
  LOGIN: 'buyer_login_required',
} as const;
export type Failure = (typeof ERRORS)[keyof typeof ERRORS];
export const PLAYGROUND = 'playground';
export const DEVICE_COOKIE = 'gyblos_device';
export const DEVICE_URL = 'https://github.com/login/device';
export const SSE = 'text/event-stream';
export const JSON_TYPE = 'application/json';
export const BYOK_SCOPE = 'external';
export const TOKEN_PREFIX = 'Bearer ';
export const CONSOLE_HEADER = 'x-gyblos-console';
export const UPGRADE = 'websocket';
