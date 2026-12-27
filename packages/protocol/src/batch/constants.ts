import { FREE_EXECUTION } from '../constants';

// Wire catalog for opt-in reusable sessions; existing inference ALPNs and vectors are unchanged.
export const BATCH_CHANNEL = {
  alpn: 'gyblos/session/4',
  version: 4,
  standardRequestBytes: 1048576,
  requestBytes: 2097152,
  responseBytes: 1048576,
  transactionIdentifier: /^[A-Za-z0-9]{1,128}$/,
  openingBytes: 524288,
  standardInputBytes: FREE_EXECUTION.inputBytes,
  inputBytes: 1048576,
  envelopeBytes: 65536,
  maxMessages: 1024,
  standardOutputTokens: 4096,
  maxOutputTokens: 32768,
  requestDomain: 'gyblos/session-request/v4\n',
  replyDomain: 'gyblos/session-rpc/v4\n',
} as const;
export const SESSION_TOP_UP = {
  alpn: 'gyblos/session-top-up/1',
  version: 1,
  requestBytes: 4096,
  replyBytes: 512,
  transactionBytes: 1232,
} as const;
export const SESSION_STOP = {
  alpn: 'gyblos/session-stop/1',
  version: 1,
  frameBytes: 512,
} as const;
export const LEGACY_SESSION_LIMITS = {
  inputBytes: 65536,
  maxOutputTokens: 128,
  requestMs: 180_000,
} as const;
export const AGENT_REQUEST_LIMITS = {
  bytesPerInputToken: 4,
  msPerInputToken: 10,
  msPerOutputToken: 100,
  maxRequestMs: 20 * 60 * 1000,
  transportMarginMs: 5_000,
  buyerMarginMs: 10_000,
  progressFrames: 128,
} as const;

export const answerBudgetBytes = (bytes: number, maxTokens: number) =>
  bytes * Math.ceil(maxTokens / BATCH_CHANNEL.standardOutputTokens);

export function withBatchOutputLimit<T extends { maxTokens: number }>(
  input: T,
): Omit<T, 'maxTokens'> & { maxTokens: number } {
  return {
    ...input,
    maxTokens: Math.min(input.maxTokens, BATCH_CHANNEL.maxOutputTokens),
  };
}

export const BATCH_METHODS = {
  PREPARE: 'prepare',
  OPEN: 'open',
  EXECUTE: 'execute',
  APPROVE: 'approve',
  SNAPSHOT: 'snapshot',
  CLOSE: 'close',
} as const;
export type BatchMethod = (typeof BATCH_METHODS)[keyof typeof BATCH_METHODS];

// Aggregate streaming output stays inside the former complete-response byte budget.
export const BATCH_STREAM = {
  deltaBytes: 8192,
  maxEvents: BATCH_CHANNEL.maxOutputTokens * 2,
  errorReserveBytes: 2048,
  events: {
    DELTA: 'delta',
    REASONING: 'reasoning',
    TERMINAL: 'terminal',
    PROGRESS: 'progress',
  },
} as const;
