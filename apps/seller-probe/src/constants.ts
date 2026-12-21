export const SELLER_PROBE = {
  maxTokens: 64,
  maxProbesPerRun: 40,
  questionMaxBytes: 2_048,
  requestMs: 60_000,
  runMs: 3_600_000,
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
  NOT_FREE: 'NOT_FREE',
  NODE_KEY: 'NODE_KEY',
  NETWORK: 'NETWORK',
  DISCOVERY: 'DISCOVERY',
  INIT: 'INIT',
  INTERNAL: 'INTERNAL',
} as const;
export type SellerProbeCode =
  (typeof SELLER_PROBE_CODES)[keyof typeof SELLER_PROBE_CODES];

export class SellerProbeError extends Error {
  constructor(readonly code: SellerProbeCode) {
    super(code);
    this.name = 'SellerProbeError';
  }
}
