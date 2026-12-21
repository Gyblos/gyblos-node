export const SELLER_PROBE = {
  maxTokens: 64,
  maxProbesPerRun: 40,
  questionMaxBytes: 2_048,
  requestMs: 60_000,
  runMs: 3_600_000,
  rotationMs: 3_600_000,
  discoveryMs: 15_000,
  sellersPerModel: 100,
} as const;

export const FREE_ATOMIC = '0';

export const SELLER_PROBE_COMMANDS = {
  INIT: 'init',
} as const;

export const SELLER_PROBE_OUTCOMES = {
  COMPLETED: 'completed',
  LIMITED: 'limited',
  UNAVAILABLE: 'unavailable',
  FAILED: 'failed',
  PAID_REFUSED: 'paidRefused',
  AUTH_REQUIRED: 'authRequired',
} as const;
export type SellerProbeOutcome =
  (typeof SELLER_PROBE_OUTCOMES)[keyof typeof SELLER_PROBE_OUTCOMES];

export const SELLER_PROBE_CODES = {
  USAGE: 'USAGE',
  QUESTION_MISSING: 'QUESTION_MISSING',
  QUESTION_INVALID: 'QUESTION_INVALID',
  WALLET_PRESENT: 'WALLET_PRESENT',
  NOT_INITIALIZED: 'NOT_INITIALIZED',
  OBSERVATIONS_OFF: 'OBSERVATIONS_OFF',
  COLLECTOR_MISSING: 'COLLECTOR_MISSING',
  NOT_FREE: 'NOT_FREE',
  NODE_KEY: 'NODE_KEY',
  DISCOVERY: 'DISCOVERY',
  INIT: 'INIT',
  RUN_TIMEOUT: 'RUN_TIMEOUT',
  LOGIN_REQUIRED: 'LOGIN_REQUIRED',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  NO_PROBE_COMPLETED: 'NO_PROBE_COMPLETED',
  CLEANUP_FAILED: 'CLEANUP_FAILED',
  INTERNAL: 'INTERNAL',
} as const;
export type SellerProbeCode =
  (typeof SELLER_PROBE_CODES)[keyof typeof SELLER_PROBE_CODES];

export const SELLER_PROBE_DIAGNOSTICS = {
  component: 'seller-probe',
  operation: 'run',
  phases: { cleanup: 'cleanup' },
} as const;

export class SellerProbeError extends Error {
  constructor(readonly code: SellerProbeCode) {
    super(code);
    this.name = 'SellerProbeError';
  }
}
