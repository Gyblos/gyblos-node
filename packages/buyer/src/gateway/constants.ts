import { HTTP_STATUS, PORTS, ROUTES } from '@gyblos/config';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import { BUYER_KEY_SELF } from '@gyblos/protocol/buyer-key-self';
import { FREE_EXECUTION } from '@gyblos/protocol/constants';
import { GATEWAY_DIAGNOSTIC_FORMAT } from '@gyblos/runtime/constants';

import {
  CHAT_ROUTES,
  CHAT_TURN_TIMEOUT_MS,
  FREE_BUYER,
  PAID_BUYER,
  PAID_BUYER_CODES,
  PAID_BUYER_HTTP_MS,
} from '../constants';

export const GATEWAY_COMMANDS = {
  START: 'start',
  STATUS: 'status',
  SERVICE: 'service',
  SERVICE_RUN: 'service-run',
} as const;
export type GatewayCommand =
  (typeof GATEWAY_COMMANDS)[keyof typeof GATEWAY_COMMANDS];

export const GATEWAY_DEFAULTS = {
  port: PORTS.buyerGateway,
  upstreamPort: PORTS.buyerProxy,
  desktopUpstreamPort: PORTS.desktopBuyer,
  maxPort: 65_535,
} as const;

export const GATEWAY_ROUTES = [
  { method: 'GET', path: BUYER_KEY_SELF.PATH, inference: false },
  { method: 'GET', path: CHAT_ROUTES.models, inference: false },
  { method: 'POST', path: ROUTES.inference, inference: true },
  { method: 'POST', path: CHAT_ROUTES.messages, inference: true },
  { method: 'POST', path: CHAT_ROUTES.responses, inference: true },
  { method: 'POST', path: CHAT_ROUTES.countTokens, inference: false },
] as const;

export const GATEWAY_HEALTH = {
  path: '/healthz',
  method: 'GET',
} as const;

export const GATEWAY_REQUEST_BACKSTOP_MS =
  PAID_BUYER_HTTP_MS + CHAT_TURN_TIMEOUT_MS + 60_000;

export const GATEWAY_TIMING = {
  maxHeaderBytes: FREE_BUYER.headers,
  headersMs: FREE_BUYER.headerMs,
  requestMs: 60_000,
  keepAliveMs: 5_000,
  backstopMs: GATEWAY_REQUEST_BACKSTOP_MS,
  writeStallMs: 60_000,
  verifyMs: 30_000,
  probeMs: 2_000,
  refusedHoldMs: 30_000,
  refusedRetryMs: 500,
} as const;
export type GatewayTiming = {
  -readonly [K in keyof typeof GATEWAY_TIMING]: number;
};

export const GATEWAY_PROBE = {
  method: 'GET',
  path: CHAT_ROUTES.models,
  expectedStatus: HTTP_STATUS.unauthorized,
  expectedCode: PAID_BUYER_CODES.UNAUTHORIZED,
  expectedScheme: PAID_BUYER.authScheme,
  maxBodyBytes: 4096,
} as const;

export const GATEWAY_STATE = {
  version: 1,
  maxBytes: 16_384,
  statusMs: 2_000,
  pollMs: 250,
} as const;

export const GATEWAY_STARTUP_CODES = {
  OPTIONS: 'GATEWAY_OPTIONS_INVALID',
  STATE: 'GATEWAY_STATE_UNAVAILABLE',
  RUNNING: 'GATEWAY_ALREADY_RUNNING',
  UPSTREAM_ABSENT: 'GATEWAY_UPSTREAM_ABSENT',
  UPSTREAM_UNVERIFIED: 'GATEWAY_UPSTREAM_UNVERIFIED',
  PORT_IN_USE: 'GATEWAY_PORT_IN_USE',
  UNKNOWN: 'GATEWAY_STARTUP_FAILED',
  STOP: 'GATEWAY_STOP_INCOMPLETE',
} as const;
export type GatewayStartupCode =
  (typeof GATEWAY_STARTUP_CODES)[keyof typeof GATEWAY_STARTUP_CODES];

export const GATEWAY_ADDRESS_MODES = {
  FORWARDED: 'forwarded',
  CLOUDFLARE: 'cloudflare',
} as const;
export type GatewayAddressMode =
  (typeof GATEWAY_ADDRESS_MODES)[keyof typeof GATEWAY_ADDRESS_MODES];
const maxConnections = 256;
export const GATEWAY_LIMITS = {
  secondsPerMinute: 60,
  ipv6Groups: 8,
  prefixGroups: 4,
  connections: maxConnections,
  bodyBytes: maxConnections * FREE_EXECUTION.requestBytes,
  addressInflight: 8,
  keyInflight: 2,
  edgeInflight: FREE_BUYER.maxHttpRequests - 1,
  unauthenticated: { burst: 10, perMinute: 30 },
  authenticated: { burst: 60, perMinute: 300 },
  key: { burst: 30, perMinute: 120 },
  addressEntries: 10_000,
  keyEntries: 2 * BUYER_API_KEYS.MAX_KEYS,
  idleMs: 900_000,
  failureWindowMs: 600_000,
  failures: 10,
  lockMs: 900_000,
  stateWriteMs: 1_000,
} as const;

export const GATEWAY_CODES = {
  UNAUTHORIZED: 'GATEWAY_UNAUTHORIZED',
  BROWSER_REFUSED: 'GATEWAY_BROWSER_REFUSED',
  REQUEST_TOO_LARGE: 'GATEWAY_REQUEST_TOO_LARGE',
  REQUEST_TIMEOUT: 'GATEWAY_REQUEST_TIMEOUT',
  UPSTREAM_UNVERIFIED: GATEWAY_STARTUP_CODES.UPSTREAM_UNVERIFIED,
  UPSTREAM_UNAVAILABLE: 'GATEWAY_UPSTREAM_UNAVAILABLE',
  UPSTREAM_FAILED: 'GATEWAY_UPSTREAM_FAILED',
  UPSTREAM_TIMEOUT: 'GATEWAY_UPSTREAM_TIMEOUT',
  RATE_LIMITED: 'GATEWAY_RATE_LIMITED',
  CONCURRENCY_LIMITED: 'GATEWAY_CONCURRENCY_LIMITED',
  BUSY: 'GATEWAY_BUSY',
  NOT_FOUND: 'GATEWAY_NOT_FOUND',
  SHUTTING_DOWN: 'GATEWAY_SHUTTING_DOWN',
  INTERNAL: 'GATEWAY_INTERNAL',
} as const;
export type GatewayCode = (typeof GATEWAY_CODES)[keyof typeof GATEWAY_CODES];

export interface GatewayReplyPolicy {
  status: number;
  noRetry: boolean;
  retryAfterSeconds?: number;
  neverSent: boolean;
}
export const GATEWAY_REPLIES: Readonly<
  Record<GatewayCode, GatewayReplyPolicy>
> = {
  [GATEWAY_CODES.UNAUTHORIZED]: {
    status: HTTP_STATUS.unauthorized,
    noRetry: true,
    neverSent: true,
  },
  [GATEWAY_CODES.BROWSER_REFUSED]: {
    status: HTTP_STATUS.forbidden,
    noRetry: true,
    neverSent: true,
  },
  [GATEWAY_CODES.REQUEST_TOO_LARGE]: {
    status: HTTP_STATUS.payloadTooLarge,
    noRetry: true,
    neverSent: true,
  },
  [GATEWAY_CODES.REQUEST_TIMEOUT]: {
    status: 408,
    noRetry: true,
    neverSent: true,
  },
  [GATEWAY_CODES.UPSTREAM_UNVERIFIED]: {
    status: HTTP_STATUS.serviceUnavailable,
    noRetry: true,
    neverSent: true,
    retryAfterSeconds: 30,
  },
  [GATEWAY_CODES.UPSTREAM_UNAVAILABLE]: {
    status: HTTP_STATUS.serviceUnavailable,
    noRetry: false,
    neverSent: true,
    retryAfterSeconds: 5,
  },
  [GATEWAY_CODES.UPSTREAM_FAILED]: {
    status: HTTP_STATUS.badGateway,
    noRetry: true,
    neverSent: false,
  },
  [GATEWAY_CODES.UPSTREAM_TIMEOUT]: {
    status: HTTP_STATUS.gatewayTimeout,
    noRetry: true,
    neverSent: false,
  },
  [GATEWAY_CODES.RATE_LIMITED]: {
    status: HTTP_STATUS.tooManyRequests,
    noRetry: false,
    neverSent: true,
    retryAfterSeconds: 1,
  },
  [GATEWAY_CODES.CONCURRENCY_LIMITED]: {
    status: HTTP_STATUS.tooManyRequests,
    noRetry: false,
    neverSent: true,
    retryAfterSeconds: 1,
  },
  [GATEWAY_CODES.BUSY]: {
    status: HTTP_STATUS.tooManyRequests,
    noRetry: false,
    neverSent: true,
    retryAfterSeconds: 1,
  },
  [GATEWAY_CODES.NOT_FOUND]: {
    status: HTTP_STATUS.notFound,
    noRetry: true,
    neverSent: true,
  },
  [GATEWAY_CODES.SHUTTING_DOWN]: {
    status: HTTP_STATUS.serviceUnavailable,
    noRetry: false,
    retryAfterSeconds: 5,
    neverSent: true,
  },
  [GATEWAY_CODES.INTERNAL]: {
    status: HTTP_STATUS.internalServerError,
    noRetry: true,
    neverSent: true,
  },
};

export const GATEWAY_HEADERS = {
  contentType: 'application/json',
  cacheControl: 'no-store',
  noRetry: FREE_BUYER.noRetryHeader,
  retryAfter: FREE_BUYER.retryAfterHeader,
} as const;

export const GATEWAY_SHARING_NOTICE =
  'Sharing: requests through this gateway pass through this computer. You can technically read their prompts and responses. Tell the people you give a key to.';

export const GATEWAY_TUNNEL_NOTICE =
  'Sharing: the tunnel provider ends the encrypted connection before this computer, so it can technically see this traffic, including the API keys clients send.';

export const GATEWAY_DIAGNOSTICS = {
  ...GATEWAY_DIAGNOSTIC_FORMAT,
  phases: {
    lifecycle: 'lifecycle',
    admission: 'admission',
    relay: 'relay',
    transport: 'transport',
  },
  operations: {
    lifecycle: 'lifecycle',
    unknown: 'unknown',
    chat: 'chat',
    responses: 'responses',
    messages: 'messages',
    tokens: 'count-tokens',
    models: 'models',
    key: 'key',
    health: 'health',
  },
  codes: {
    started: 'GATEWAY_STARTED',
    writeFailed: 'GATEWAY_STATE_WRITE_FAILED',
    closeFailed: 'GATEWAY_LISTENER_CLOSE_FAILED',
    releaseFailed: 'GATEWAY_LOCK_RELEASE_FAILED',
    headersTooLarge: 'GATEWAY_HEADERS_TOO_LARGE',
    headerTimeout: 'GATEWAY_HEADER_TIMEOUT',
    connectionLimit: 'GATEWAY_CONNECTION_LIMITED',
    stopped: 'GATEWAY_STOPPED',
    forwarded: 'GATEWAY_FORWARDED',
    stall: 'GATEWAY_CLIENT_WRITE_STALL',
    disconnect: 'GATEWAY_CLIENT_DISCONNECTED',
    unidentified: 'GATEWAY_ADDRESS_UNIDENTIFIED',
    forced: 'GATEWAY_FORCED_STOP',
  },
  statusDivisor: 100,
} as const;

export const GATEWAY_SCOPE = {
  LOOPBACK: 'loopback',
  ANY: 'any',
  PRIVATE: 'private',
  PUBLIC: 'public',
  NAME: 'name',
} as const;

export const GATEWAY_EXPOSURE_MODE = {
  UNKNOWN: 'unknown',
  LOCAL: 'local',
  LAN: 'lan',
  PUBLIC: GATEWAY_SCOPE.PUBLIC,
} as const;

export const PRIVATE_IPV4_RANGES = [
  [10, 0, 255],
  [172, 16, 31],
  [192, 168, 168],
  [169, 254, 254],
  [100, 64, 127],
] as const;
