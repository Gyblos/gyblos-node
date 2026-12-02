import { HTTP_STATUS, PORTS } from '@gyblos/config';

import { FREE_BUYER, PAID_BUYER, PAID_BUYER_CODES } from '../constants';

export const GATEWAY_COMMANDS = {
  START: 'start',
  STATUS: 'status',
} as const;
export type GatewayCommand =
  (typeof GATEWAY_COMMANDS)[keyof typeof GATEWAY_COMMANDS];

export const GATEWAY_DEFAULTS = {
  port: PORTS.buyerGateway,
  upstreamPort: PORTS.buyerProxy,
  desktopUpstreamPort: PORTS.desktopBuyer,
  maxPort: 65_535,
} as const;

export const GATEWAY_HEALTH = {
  path: '/healthz',
  method: 'GET',
  ready: 'ok',
  unavailable: 'unavailable',
} as const;

export const GATEWAY_TIMING = {
  maxHeaderBytes: FREE_BUYER.headers,
  headersMs: FREE_BUYER.headerMs,
  requestMs: 60_000,
  keepAliveMs: 5_000,
  drainMs: PAID_BUYER.drainMs,
  probeMs: 2_000,
  refusedHoldMs: 30_000,
  refusedRetryMs: 500,
} as const;
export type GatewayTiming = {
  -readonly [K in keyof typeof GATEWAY_TIMING]: number;
};

export const GATEWAY_PROBE = {
  method: 'GET',
  path: '/v1/models',
  expectedStatus: HTTP_STATUS.unauthorized,
  expectedCode: PAID_BUYER_CODES.UNAUTHORIZED,
  expectedScheme: PAID_BUYER.authScheme,
  maxBodyBytes: 4096,
} as const;

export const GATEWAY_STATE = {
  version: 1,
  maxBytes: 4096,
  statusMs: 2_000,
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

export const GATEWAY_CODES = {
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
  close?: boolean;
}
export const GATEWAY_REPLIES: Readonly<
  Record<GatewayCode, GatewayReplyPolicy>
> = {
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
    close: true,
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
