// Rate-limit IP key constants, private diagnostic log states, error codes and the degraded-logging
// warning.
// Rate-limit key used when no client address header is present.
export const LOCAL_CLIENT_KEY = 'local';

// IPv6 text layout for ip-key: eight hextets, with the first four forming the /64 prefix.
export const IPV6 = {
  groups: 8,
  prefixGroups: 4,
  hexRadix: 16,
} as const;

export const TURN_MS = 10;

export const UNKNOWN_ERROR_NAME = 'UnknownError';

export const DIAGNOSTIC_LEVELS = {
  DEBUG: 'debug',
  INFO: 'info',
  WARN: 'warn',
  ERROR: 'error',
} as const;
export type DiagnosticLevel =
  (typeof DIAGNOSTIC_LEVELS)[keyof typeof DIAGNOSTIC_LEVELS];
export const DIAGNOSTIC_OUTCOMES = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  CANCELLED: 'cancelled',
  TIMEOUT: 'timeout',
  CLEANUP_FAILURE: 'cleanup_failure',
} as const;
export type DiagnosticOutcome =
  (typeof DIAGNOSTIC_OUTCOMES)[keyof typeof DIAGNOSTIC_OUTCOMES];
export const DIAGNOSTIC_CAUSES = {
  UNKNOWN: 'unknown',
  ASSERTION: 'assertion',
  ABORT: 'abort',
  TIMEOUT: 'timeout',
  SYNTAX: 'syntax',
  UNAVAILABLE: 'unavailable',
} as const;
export type DiagnosticCause =
  (typeof DIAGNOSTIC_CAUSES)[keyof typeof DIAGNOSTIC_CAUSES];
export const DIAGNOSTIC_FORMAT = {
  schema: 1,
  sourceVersion: 'source',
  tokenCharacters: 80,
  followMs: 250,
  defaultRecords: 100,
  maxRecords: 1000,
  directoryEntryFactor: 4,
  maxInstructionIndex: 255,
  maxProgramError: 0xffff_ffff,
  maxTimingSteps: 24,
  maxTimingIndex: 64,
} as const;
export const DIAGNOSTIC_STEP_CODES = {
  OK: 'STEP_OK',
  FAILED: 'STEP_FAILED',
  ABORTED: 'STEP_ABORTED',
  TIMEOUT: 'STEP_TIMEOUT',
} as const;
export const REQUEST_TIMING_PHASES = {
  CATALOG: 'catalog',
  CONNECT_HTTPS: 'connect-https',
  CONNECT_IROH: 'connect-iroh',
  QUOTE: 'quote',
  QUOTE_WINNER: 'quote-winner',
  CHANNEL_CHECK: 'channel-check',
  RPC_READ: 'rpc-read',
  CHANNEL_OPEN: 'channel-open',
  DISPATCH: 'dispatch',
  FIRST_BYTE: 'first-byte',
  GENERATION: 'generation',
  CLOSE: 'close',
} as const;
export const REQUEST_TIMING_MARKS = {
  START: 'start',
  WINNER: 'winner',
  DISPATCH: REQUEST_TIMING_PHASES.DISPATCH,
  FIRST_BYTE: REQUEST_TIMING_PHASES.FIRST_BYTE,
  FIRST_TEXT: 'first-text',
  LAST_BYTE: 'last-byte',
} as const;
export const REQUEST_TIMING_RELAYS = {
  NA1: 'na1',
  NA2: 'na2',
  OTHER: 'other',
} as const;
export type RequestTimingPhase =
  (typeof REQUEST_TIMING_PHASES)[keyof typeof REQUEST_TIMING_PHASES];
export type RequestTimingMark =
  (typeof REQUEST_TIMING_MARKS)[keyof typeof REQUEST_TIMING_MARKS];
export type RequestTimingRelay =
  (typeof REQUEST_TIMING_RELAYS)[keyof typeof REQUEST_TIMING_RELAYS];
export type DiagnosticStepCode =
  (typeof DIAGNOSTIC_STEP_CODES)[keyof typeof DIAGNOSTIC_STEP_CODES];
export const DIAGNOSTIC_READ_ERROR = 'DIAGNOSTICS_UNAVAILABLE';

export const PRIVATE_LOG_STATES = {
  READY: 'ready',
  DEGRADED: 'degraded',
  CLOSED: 'closed',
} as const;

export const PRIVATE_LOG_CODES = {
  UNSAFE_PATH: 'UNSAFE_PATH',
  STORAGE_LIMIT: 'STORAGE_LIMIT',
  RECORD_LIMIT: 'RECORD_LIMIT',
  QUEUE_FULL: 'QUEUE_FULL',
  PERSISTENCE_FAILED: 'PERSISTENCE_FAILED',
  DRAIN_TIMEOUT: 'DRAIN_TIMEOUT',
  CLOSED: 'CLOSED',
} as const;

export const PRIVATE_LOG_WARNING =
  'Private diagnostic logging is degraded; inspect local diagnostic health.';

export type PrivateLogState =
  (typeof PRIVATE_LOG_STATES)[keyof typeof PRIVATE_LOG_STATES];
export type PrivateLogCode =
  (typeof PRIVATE_LOG_CODES)[keyof typeof PRIVATE_LOG_CODES];

// Private state files (private-file.ts): one static failure, so paths and OS text never leave.
export const PRIVATE_FILE_CODES = {
  UNAVAILABLE: 'PRIVATE_FILE_UNAVAILABLE',
} as const;
export const PRIVATE_FILE_READ = { attempts: 5 } as const;
export const PRIVATE_FILE_PUBLICATION = { links: 2n } as const;
export const PROCESS_LOCK = {
  maxBytes: 1024,
  maxPid: 2_147_483_647,
  guardSuffix: '.takeover',
  successorSuffix: '.next',
  emptyGraceMs: 10_000,
  maxLinks: 2,
  holderCheckMs: 10_000,
  windowsExclusiveOpen: 0x10000000,
  placeReadMs: 2_000,
} as const;
export const NO_HARD_LINK_CODES: ReadonlySet<string> = new Set([
  'EPERM',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EXDEV',
  'ENOSYS',
]);
