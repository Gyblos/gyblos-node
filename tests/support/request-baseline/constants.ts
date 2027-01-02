export const ANSWER_OUTCOMES = {
  COMPLETE: 'complete',
  TOOL_ONLY: 'tool-only',
  NO_TEXT: 'no-text',
  MISSING_USAGE: 'missing-usage',
  TRUNCATED: 'truncated',
  ERROR: 'error',
  REFUSED: 'refused',
  CANCELLED: 'cancelled',
  TIMED_OUT: 'timed-out',
} as const;
export type AnswerOutcome =
  (typeof ANSWER_OUTCOMES)[keyof typeof ANSWER_OUTCOMES];

export const BASELINE_PATHS = {
  FREE_FIRST: 'free-first',
  FREE_REPEAT: 'free-repeat',
  PAID_OPEN: 'paid-open',
  PAID_REUSE: 'paid-reuse',
} as const;
export type BaselinePath = (typeof BASELINE_PATHS)[keyof typeof BASELINE_PATHS];

export const BASELINE_LIFECYCLES = {
  FREE: 'free',
  OPENED: 'opened',
  REUSED: 'reused',
  UNPROVEN: 'unproven',
} as const;
export type BaselineLifecycle =
  (typeof BASELINE_LIFECYCLES)[keyof typeof BASELINE_LIFECYCLES];

export const BASELINE_SEGMENTS = {
  BEFORE_ENGINE: 'before-engine',
  ENGINE_WAIT: 'engine-wait',
  RETURN: 'return',
  STREAM: 'stream',
  FINISH: 'finish',
} as const;
export type BaselineSegment =
  (typeof BASELINE_SEGMENTS)[keyof typeof BASELINE_SEGMENTS];

export const BASELINE_DEFAULTS = {
  rounds: 3,
  repeats: 2,
  overhead: 0,
  chainReadMs: 100,
  sellerMessageMs: 50,
  engineFirstMs: 20,
  engineEveryMs: 5,
  tokens: 8,
} as const;

export const BASELINE_LIMITS = {
  rounds: 1_000,
  repeats: 400,
  overhead: 1_000,
  delayMs: 10_000,
  tokens: 1_000,
} as const;

export const BASELINE = {
  requestMs: 60_000,
  settleMs: 10_000,
  pollMs: 2,
  requestGapMs: 1_000,
  steadyMs: 20,
  clockToleranceMs: 50,
  tailSamples: 100,
  promptTokens: 12,
  firstWord: 'baseline-w0',
  tag: /\[baseline-\d+\]/,
} as const;
