// Transport route names, relay configuration error codes, relay token length bounds, HTTP-over-Iroh
// framing limits and internal stream deadlines. Operator-tunable capacity lives in @gyblos/config.

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { HTTPS_PEER } from '@gyblos/protocol/https-peer';

// Wire-visible framing limits; tests pin these values.
export const HTTP_OVER_IROH = {
  bodyBytes: 64 * 1024,
  headerBytes: 24 * 1024,
  responseBytes: 256 * 1024,
  maxHeaders: 32,
  headerTerminatorBytes: 4,
  maxHttpStatus: 599,
  streamCloseCode: 1n,
} as const;

export const IROH_RELAY_COUNTERS = {
  connected: 'socket:relay_conns_success',
  closed: 'socket:relay_conns_closed',
} as const;

export const IROH_DEADLINES = {
  engineProgressMs: 10_000,
  ingressMs: 5_000,
  turnWaitMs: 2_500,
  egressMs: 5_000,
  topUpMs: BATCH_SESSION_DEFAULTS.topUpMs,
  connectionIdleMs: 30_000,
  yieldPlaceMs: 1_000,
  connectionLifetimeMs: 15 * 60_000,
  routePollMs: 100,
} as const;

export const SILENT_CONNECTIONS = { perBuyer: 4, total: 8 } as const;

export const WINDOW_LAUNCH_FRAMES = 3;
export const WINDOW_STREAMS_PER_SPARE_CREDIT = 7;

export const BATCH_IO = {
  receiveBytes: BATCH_CHANNEL.requestBytes + CONTROL_LIMITS.prefixBytes,
  pieceBytes: 64 * 1024,
  ingressBytesPerMs: 60,
  ingressTotalMs: 40_000,
} as const;

// `net.isIP` results.
export const IP_FAMILIES = { V4: 4, V6: 6 } as const;
// The loopback forms relay-only accepts for a same-machine direct path.
export const LOOPBACK = { v4FirstOctet: '127', v6: '::1' } as const;
export const TRANSPORT_ROUTES = {
  LOOPBACK: 'loopback',
  HTTPS: HTTPS_PEER.scheme,
  DIRECT: 'iroh-direct',
  RELAY: 'iroh-relay',
  UNKNOWN: 'unknown',
} as const;

// Per-peer connection caps apply per family: a buyer may hold one control (quote) and one data
// (execution) connection at once, because the seller can still hold a just-closed control connection.
export const CONNECTION_FAMILIES = {
  CONTROL: 'control',
  DATA: 'data',
  RECEIPT: 'receipt',
  STOP: 'stop',
  TOP_UP: 'top-up',
} as const;
export type ConnectionFamily =
  (typeof CONNECTION_FAMILIES)[keyof typeof CONNECTION_FAMILIES];

export const ROUTE_DISCREPANCY = 'route-discrepancy' as const;

export const RELAY_CONFIGURATION_CODES = {
  INVALID_URLS: 'INVALID_RELAY_URLS',
  UNCONFIGURED: 'UNCONFIGURED_RELAY',
  REQUIRED: 'RELAY_REQUIRED',
  MAP_FAILED: 'RELAY_MAP_FAILED',
  INVALID_TOKEN: 'INVALID_RELAY_TOKEN',
  INVALID_TOKEN_LENGTH: 'INVALID_RELAY_TOKEN_LENGTH',
  DIRECT_CANDIDATE: 'RELAY_ONLY_DIRECT_CANDIDATE',
} as const;

export const RELAY_TOKEN_LENGTH = { min: 32, max: 512 } as const;

export type RelayConfigurationCode =
  (typeof RELAY_CONFIGURATION_CODES)[keyof typeof RELAY_CONFIGURATION_CODES];
