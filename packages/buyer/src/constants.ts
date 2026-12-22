// Buyer call outcomes, phases, journal states, proxy error codes, measurement schema version, call and
// proof bounds, error diagnostic codes and synthetic inference case names.
import { TRANSPORT_TIMEOUTS, UNITS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BUYER_CONFIG_LIMITS,
  BUYER_SELECTION_FILE,
} from '@gyblos/node/buyer-init-constants';
import { NETWORK_CATALOG } from '@gyblos/node/catalog-constants';
import {
  BUYER_EXPIRED_CHANNEL_DIAGNOSTICS,
  BUYER_PAID_TIMEOUTS,
} from '@gyblos/node/constants';
import { WITHDRAW_PHASES } from '@gyblos/payments-upto/batch-session';
import { AGENT_REQUEST_LIMITS } from '@gyblos/protocol/batch-channel';
import { BUYER_API, BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import {
  PROTOCOL_ERROR_CODES,
  type ProtocolErrorCode,
} from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';

export const CHAT_COMMANDS = {
  NEW: '/new',
  EXIT: '/exit',
  SETTLE: '/settle',
} as const;
export const CHAT_TURN_STATUSES = {
  COMPLETE: 'complete',
  UNCERTAIN: 'uncertain',
  REJECTED: 'rejected',
} as const;
export const CHAT_INPUT_BYTES = 64_000;

export const BUYER_SELECTION_CODES = {
  NO_OFFER: 'NO_ACCEPTABLE_CONTROL_OFFER',
  INVALID: 'INVALID_BUYER_SELECTION_CONFIG',
  CHANNEL_ID_RETIRED: 'BUYER_CHANNEL_ID_RETIRED',
  TOTAL_DEPOSIT_RETIRED: 'BUYER_TOTAL_DEPOSIT_RETIRED',
  DEPOSIT_MINIMUM: BUYER_SIDECAR.DEPOSIT_MINIMUM,
  SESSION_REQUIRED: BUYER_SIDECAR.SESSION_REQUIRED,
  LIMIT: 'BUYER_SELECTION_LIMIT',
  DISCOVERY_STATE: 'BUYER_DISCOVERY_STATE_UNAVAILABLE',
  DISCOVERY_LIMIT: 'BUYER_DISCOVERY_LIMIT',
  IDENTITY_STATE: 'BUYER_IDENTITY_STATE_UNAVAILABLE',
  IDENTITY: 'BUYER_IDENTITY_UNAVAILABLE',
} as const;
// Why one seller dropped out of a selection; printed by the free buyer, never with addresses.
export const SELLER_FAILURE_PHASES = {
  IDENTITY: 'identity',
  CONNECT: 'connect',
  DISCOVERY: 'discovery',
  QUOTE: 'quote',
  TIMEOUT: 'timeout',
} as const;
export type SellerFailurePhase =
  (typeof SELLER_FAILURE_PHASES)[keyof typeof SELLER_FAILURE_PHASES];
export const SELLER_FAILURES = {
  LINE: 'FREE_BUYER_SELLER_FAILED',
  IDENTITY: 'SELLER_IDENTITY_UNVERIFIED',
  DISCOVERY: 'SELLER_DISCOVERY_REJECTED',
  UNKNOWN: 'SELLER_ERROR_UNKNOWN',
  nodeIdChars: 8,
  msPerSecond: 1000,
} as const;
export const BUYER_MODELS = {
  maxModels: 32,
  maxAliases: 8,
  nameCharacters: 128,
  namePattern: /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/,
  // How many names a refusal for an unknown model lists.
  listedInErrors: 16,
} as const;
export const CATALOG_ROUTES = {
  refreshMs: NETWORK_CATALOG.REFRESH_MS,
  retryMs: 5_000,
  readMs: 30_000,
} as const;
export const BUYER_CATALOG_DIAGNOSTICS = {
  component: 'buyer-catalog',
  operation: 'routes',
  phases: {
    REFRESH: 'refresh',
  },
  codes: {
    REFRESH_FAILED: 'BUYER_CATALOG_REFRESH_FAILED',
  },
} as const;
export const BUYER_SELECTION = {
  statsFile: 'selection-stats.json',
  maxConfigBytes: BUYER_SELECTION_FILE.maxBytes,
  maxSellers: 16,
  maxConfirmedListings: BUYER_CONFIG_LIMITS.confirmedListings,
  maxDecisions: 1024,
  snapshotMs: 10000,
  snapshotBusyRetryMs: 250,
  windowMs: 3000,
  // How long another seller's quote waits for the one that served this conversation before.
  preferMs: 500,
  // Conversations remembered for that preference, in memory only.
  stickyConversations: 256,
  minWindowMs: 100,
  // Well inside CONTROL_LIMITS.quoteLifetimeMs, so a quote that wins late is still fresh.
  maxWindowMs: 10_000,
  conflictStatus: 409,
  requestIdCharacters: 128,
  endpointCharacters: 2048,
  directAddressCharacters: 256,
  directAddresses: 16,
  signatureHexCharacters: 128,
  randomRange: 0x100000000,
  cooldownMs: 30000,
  // A seller failing again and again waits twice as long each time, up to ten minutes (backoff).
  maxCooldownMs: 600_000,
  maxBackoffSteps: 6,
  // A cached seller snapshot is used only while its presence and catalog stay current this long more.
  snapshotMarginMs: 15_000,
  // Sellers remembered at once; the memory starts over when full.
  maxCachedSellers: 1024,
  renewalWaitsMs: [250, 750, 2000, 3000, 4000],
} as const;

// Discovery replay metadata is separate from payment authorization journals and selection telemetry.
export const BUYER_DISCOVERY = {
  stateFile: 'discovery-state-v2.json',
  lockFile: 'discovery-state-v2.lock',
  lockStaleMs: 30_000,
  schemaVersion: 1,
  maxPages: 8,
  wrapStart: { radix: 16, digits: 8, nodeIdDigits: 64 },
  pageSize: 200,
  rereadPageSize: 199,
  rereadTimeoutMs: 3000,
  renewalWaitMs: 1000,
  timeoutMs: 10000,
  maxStateBytes: 1048576,
  maxStateRows: 1024,
  evictAfterMs: 3_600_000,
  openLookups: 16,
  openLookupConcurrency: 4,
  openRefusals: 1024,
  openRefusalMs: 300_000,
} as const;

export const ERROR_DIAGNOSTICS = {
  ASSERTION: 'ASSERTION_FAILED',
  UNKNOWN: 'EXECUTION_INTERRUPTED_OR_UNKNOWN',
  ABORTED: 'REQUEST_ABORTED',
  TIMEOUT: 'REQUEST_TIMEOUT',
  RESPONSE_INVALID: 'RESPONSE_INVALID',
} as const;
export const BUYER_OPENING_RECONCILE_DIAGNOSTICS = {
  component: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.component,
  operation: 'reconcile-opening',
  phases: { RECONCILE: BUYER_EXPIRED_CHANNEL_DIAGNOSTICS.phases.RECONCILE },
  codes: [
    ...Object.values(PROTOCOL_ERROR_CODES),
    ...Object.values(ERROR_DIAGNOSTICS),
    ...Object.values(SESSION_CODES),
    PRIVATE_FILE_CODES.UNAVAILABLE,
  ],
} as const;
export const BUYER_OPENING_RECONCILE = {
  budgetMs: BATCH_SESSION_DEFAULTS.openingProbeMs,
} as const;
export const BUYER_CHANNEL_OBSERVATION = {
  backgroundMs: BATCH_SESSION_DEFAULTS.pollMs,
  staleMs: 60_000,
  refreshMs: 40_000,
  idleMs: 480_000,
} as const;

export type ErrorDiagnosticCode =
  | ProtocolErrorCode
  | (typeof ERROR_DIAGNOSTICS)[keyof typeof ERROR_DIAGNOSTICS];

// Local non-streaming compatibility surface; execution wire codes stay protocol-owned.
export const FREE_BUYER = {
  maxHttpRequests: 4,
  completionObject: 'chat.completion',
  chunkObject: 'chat.completion.chunk',
  streamContentType: 'text/event-stream',
  streamDone: '[DONE]',
  errorType: 'gyblos_error',
  contentType: 'application/json',
  // Header the official OpenAI SDKs honor to skip their automatic retries.
  noRetryHeader: 'x-should-retry',
  retryAfterHeader: 'retry-after',
  // How long /v1/models waits for verified catalogs to report each model's context.
  modelContextMs: 4000,
  // How long one read of a route's context serves /v1/models before sellers are read again.
  modelContextCacheMs: 30_000,
  // A seller that answered a conversation this recently likely still holds it in its prompt cache (Ollama
  // keeps a model loaded 5 minutes by default), so the next turn does not send it the full input size.
  warmCacheMs: 240_000,
  requestMs: 180000,
  // How long a free request waits for a seller this buyer is already using to be handed back before it
  // is busy (429). It counts against requestMs.
  sellerWaitMs: 60_000,
  // Times one request may go to another seller after its prompt was sent (failover "safe").
  maxResends: 2,
  headerMs: 10000,
  headers: 16384,
} as const;
export const PERSONAL_PLACEHOLDERS = {
  POSIX_HOME: '/home/user',
  WINDOWS_HOME: 'C:\\Users\\user',
  USER: 'user',
  HOST: 'user-host',
} as const;
export const PERSONAL_MASK = {
  minHomeCharacters: 4,
  minHostCharacters: 6,
  hostShape: /[.\d-]/u,
} as const;

export const FREE_BUYER_CODES = {
  INVALID: 'FREE_BUYER_INVALID_REQUEST',
  CANCELLED: 'FREE_BUYER_CANCELLED_BEFORE_DISPATCH',
  UNAVAILABLE: 'FREE_BUYER_NO_OFFER',
  CONFIG: 'FREE_BUYER_CONFIGURATION_REQUIRED',
  BUSY: 'FREE_BUYER_BUSY',
  INTERNAL: 'FREE_BUYER_INTERNAL',
  TOO_LARGE: 'FREE_BUYER_REQUEST_TOO_LARGE',
  TIMEOUT: 'FREE_BUYER_TIMEOUT',
  // The request names a model this endpoint does not serve.
  MODEL: 'FREE_BUYER_MODEL_NOT_FOUND',
} as const;
export type FreeBuyerCode =
  (typeof FREE_BUYER_CODES)[keyof typeof FREE_BUYER_CODES];
// Shared paid-buyer refusals remain available through the buyer's existing entry.
export { PAID_BUYER_CODES, type PaidBuyerCode } from '@gyblos/node/constants';
// Paid reconciliation's exit codes: 0 when nothing blocks payments.
export const PAID_WITHDRAW_EXIT = { FAILED: 1, AGAIN: 2 } as const;
export const PAID_WITHDRAW_FLAGS = { YES: '--yes' } as const;
// Why paid withdrawal stopped, with what to fix; printed alone, never with paths or URLs.
export const PAID_WITHDRAW_CODES = {
  NETWORK:
    'PAID_WITHDRAW_NETWORK_MISMATCH: role.json rpcUrl must serve the network of the role mint: mainnet for mainnet USDC, devnet otherwise',
  NOT_CONFIRMED:
    'PAID_WITHDRAW_NOT_CONFIRMED: nothing was signed; on mainnet, answer y in an interactive terminal or pass --yes',
  ROLE: 'PAID_WITHDRAW_ROLE_INVALID: the buyer role or its wallet key is missing or does not match; in a new home, run `gyblos buyer init` first',
  INCOMPLETE:
    'PAID_WITHDRAW_INCOMPLETE: stop the paid buyer, check the RPC, the wallet SOL and the buyer home, then run again',
  REFUSED:
    'PAID_WITHDRAW_REFUSED: a journaled channel is not this buyer’s with its terms; nothing was signed for it',
  FAILED:
    'PAID_WITHDRAW_FAILED: a channel’s step failed (see its failure code); the others went on, run again later',
  PHASES: {
    [WITHDRAW_PHASES.POOL]:
      'PAID_WITHDRAW_JOURNAL: the buyer’s local payment journal refused the channel; stop the paid buyer and check the buyer home, then run again',
    [WITHDRAW_PHASES.OPENING]:
      'PAID_WITHDRAW_OPENING: a channel’s original opening could not be verified; check the buyer home’s payment records and the RPC, then run again',
    [WITHDRAW_PHASES.OBSERVATION]:
      'PAID_WITHDRAW_OBSERVATION: the chain could not provide the evidence a step needs; check the RPC, then run again',
    [WITHDRAW_PHASES.WITHDRAWAL]:
      'PAID_WITHDRAW_SIGNING: a channel’s withdrawal could not be signed or sent; check the wallet SOL and the RPC, then run again',
  },
} as const;
export const BUYER_SETTINGS_MESSAGES = {
  INIT_REQUIRED: 'Run `gyblos buyer init` first.',
  MISSING: 'Missing buyer settings.',
  UNSAFE_HOME:
    'The buyer folder could not be checked safely. Make sure it belongs to you and only you can open it (`chmod 700`); its settings and keys were left as they are.',
} as const;
export const BUYER_BALANCE_CODES = {
  MISSING: 'BUYER_BALANCE_MISSING',
  UNAVAILABLE: 'BUYER_BALANCE_UNAVAILABLE',
} as const;
export const isFreeAtomic = (maxAtomic: string) => maxAtomic === '0';
export const PAID_BUYER = {
  // The whole request, from selection to the seller's terminal.
  requestMs: BUYER_PAID_TIMEOUTS.requestMs,
  // Checking the settlement on chain and recording the outcome, once the terminal arrived.
  receiptMs: BUYER_PAID_TIMEOUTS.receiptMs,
  // On shutdown, how long a running paid request may finish its receipt and record.
  drainMs: 90000,
  // Outcomes for reconciliation, one JSON line each, in the buyer home.
  // Channels reconciliation resolved, one JSON line each, beside the records.
  reconciliationsFile: 'paid-reconciliations.jsonl',
  // Past this size the records file, and the reconciliations file, refuse new lines.
  recordsBytes: 1048576,
  // A paid buyer quotes paid sellers only; a free winner is skipped this many times at most.
  freeSkips: 8,
  // The JSON field that carries the payment summary in completions and errors.
  paymentField: BUYER_API.PAYMENT_FIELD,
  observationHeader: 'x-gyblos-payment-observation',
  observationValue: '1',
  requestDigestField: 'gyblos_request_digest',
  // The endpoint's bearer token, private in the buyer home; OpenAI SDKs send it as their apiKey.
  tokenFile: 'api-token',
  tokenBytes: 32,
  // Those bytes as unpadded base64url.
  tokenChars: 43,
  // Random hex in the temporary name the token is written under before it is linked into place.
  stagedSuffixBytes: 8,
  // A larger file is not one this buyer wrote.
  tokenFileBytes: 256,
  authScheme: 'Bearer',
  // The header Anthropic SDKs carry their key in; Node lowercases incoming header names.
  apiKeyHeader: 'x-api-key',
} as const;
// The paid endpoint's HTTP deadline: the request, a stream still connecting, then the receipt check
// and the record, each within its own bound.
export const PAID_BUYER_HTTP_MS =
  PAID_BUYER.requestMs +
  TRANSPORT_TIMEOUTS.connectMs +
  2 * PAID_BUYER.receiptMs;
export const CHAT_TURN_TIMEOUT_MS =
  PAID_BUYER_HTTP_MS -
  PAID_BUYER.requestMs +
  Math.max(
    PAID_BUYER.requestMs,
    AGENT_REQUEST_LIMITS.maxRequestMs +
      BATCH_SESSION_DEFAULTS.openMs +
      AGENT_REQUEST_LIMITS.buyerMarginMs,
  ) +
  UNITS.millisecondsPerSecond;
// Preserve the existing buyer entry for shared payment outcomes.
export { PAID_VERDICTS, type PaidVerdict } from '@gyblos/node/constants';
export * from './requote-constants';
// The OpenAI-compatible subset the free buyer accepts, and the fixed reasons it gives for refusing one.
export * from './chat-constants';
// Why `buyer:free` could not start; printed after FREE_BUYER_CODES.CONFIG with a next step.
export const FREE_BUYER_STARTUP = {
  LOGIN_REQUIRED: 'BUYER_LOGIN_REQUIRED',
  TELEMETRY_CONFIG: 'BUYER_TELEMETRY_CONFIG_INVALID',
  ROLE_MISSING: 'BUYER_ROLE_MISSING',
  ROLE_INVALID: 'BUYER_ROLE_INVALID',
  NOT_BUYER: 'BUYER_ROLE_NOT_BUYER',
  SELECTION_MISSING: 'SELECTION_CONFIG_MISSING',
  SELECTION_INVALID: 'SELECTION_CONFIG_INVALID',
  DEPOSIT_MINIMUM: BUYER_SELECTION_CODES.DEPOSIT_MINIMUM,
  SESSION_REQUIRED: BUYER_SELECTION_CODES.SESSION_REQUIRED,
  CHANNEL_ID_RETIRED: BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED,
  TOTAL_DEPOSIT_RETIRED: BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED,
  STATS_INVALID: 'SELECTION_STATS_INVALID',
  DISCOVERY_STATE: 'DISCOVERY_STATE_UNAVAILABLE',
  IDENTITY_STATE: 'IDENTITY_STATE_UNAVAILABLE',
  MAX_TOKENS: 'SELECTION_MAX_TOKENS_TOO_HIGH',
  REASONING: 'SELECTION_REASONING_UNSUPPORTED',
  NODE_KEY: 'BUYER_NODE_KEY_MISMATCH',
  PORT_IN_USE: 'BUYER_PORT_IN_USE',
  // Paid mode: the role's RPC, or the request's network or asset, is not the devnet test token.
  PAID_NETWORK: 'BUYER_PAYMENT_NETWORK_MISMATCH',
  // A recounted quote for a model without the pinned tokenizer, or a declared quote for one with it.
  PAID_MODEL: 'BUYER_PAID_MODEL_UNSUPPORTED',
  // The explicit paid entry serves only `request.selection`; a `models` list needs the automatic buyer.
  PAID_MODELS: 'BUYER_PAID_MODELS_UNSUPPORTED',
  PAID_KEY: 'BUYER_WALLET_KEY_INVALID',
  SELLER_UNKNOWN: 'BUYER_SELLER_UNKNOWN',
  TOKENIZER: BUYER_API.TOKENIZER_UNAVAILABLE,
  // Unreadable, or held by another buyer process.
  JOURNAL: 'BUYER_PAYMENT_JOURNAL_UNAVAILABLE',
  // The paid endpoint's token file is not a private regular file holding a token.
  PAID_TOKEN: 'BUYER_API_TOKEN_INVALID',
  UNKNOWN: 'BUYER_STARTUP_FAILED',
} as const;
export type FreeBuyerStartupReason =
  (typeof FREE_BUYER_STARTUP)[keyof typeof FREE_BUYER_STARTUP];

// Local HTTP terminal metadata; never changes a signed protocol record.
export const BUYER_EXECUTION_FIELD = BUYER_API.EXECUTION_FIELD;

// The guided form uses this explicit marker to clear a nullable field without changing blank defaults.
export const BUYER_INIT_INPUT = { CLEAR: '-', EMPTY_LABEL: 'none' } as const;

// Operational HTTP diagnostics, separate from inference observations and receipts.
export const BUYER_HTTP_DIAGNOSTICS = {
  component: 'buyer-http',
  operation: 'chat',
  phases: {
    ADMISSION: 'admission',
    INPUT: 'input',
    EXECUTE: 'execute',
    RESPONSE: 'response',
  },
  codes: {
    COMPLETE: 'HTTP_COMPLETE',
    CLOSED: 'HTTP_CONNECTION_CLOSED',
    REFUSED: 'HTTP_REFUSED',
  },
} as const;

export const BUYER_LISTING_DIAGNOSTICS = {
  component: 'buyer-listing',
  operation: 'record',
  phases: { READ: 'read', WRITE: 'write', RELEASE: 'release' },
  codes: {
    READ_FAILED: 'BUYER_LISTING_READ_FAILED',
    RECORD_FAILED: 'BUYER_LISTING_RECORD_FAILED',
    RELEASE_FAILED: 'BUYER_LISTING_LOCK_RELEASE_FAILED',
  },
} as const;

export const PROFILE_DIAGNOSTICS = {
  component: 'buyer',
  operation: 'profile',
  phases: { LOCK: 'lock', REVOKE: 'revoke' },
  code: 'PROFILE_CLEANUP_FAILED',
} as const;
