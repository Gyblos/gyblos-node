// Seller node lifecycle states and the local role-config schema version. Values only; no wallet,
// network or process actions.
import type { NODE_ENVIRONMENT } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { DECLARED_ESTIMATE, INPUT_RESERVE } from '@gyblos/core/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_KINDS,
  REQUEST_OPTIONS,
  type EngineKind,
  type RequestOption,
} from '@gyblos/protocol/constants';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';

export const MAX_FIRST_PREFIXES_BEFORE_CONTINUATION = 2;

export const NODE_STATES = {
  STOPPED: 'stopped',
  STARTING: 'starting',
  RUNNING: 'running',
} as const;
export type NodeState = (typeof NODE_STATES)[keyof typeof NODE_STATES];

// Schema of role config files in the local home; independent of the offer wire schema.
export const ROLE_CONFIG_SCHEMA_VERSION = 1;

export const TOKENIZER_ORIGIN = 'https://huggingface.co';
export const TOKENIZER_DOWNLOAD_TIMEOUT_MS = 60_000;
// Per artifact, measured on the decoded response stream rather than Content-Length.
export const TOKENIZER_DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;

export const NODE_ERROR_CODES = {
  TOKENIZER_DOWNLOAD_FAILED: 'TOKENIZER_DOWNLOAD_FAILED',
  TOKENIZER_DOWNLOAD_TOO_LARGE: 'TOKENIZER_DOWNLOAD_TOO_LARGE',
  TOKENIZER_ARTIFACT_INVALID: 'TOKENIZER_ARTIFACT_INVALID',
  TOKENIZER_UNAVAILABLE: 'TOKENIZER_UNAVAILABLE',
  INVALID_ROLE_CONFIGURATION: 'INVALID_ROLE_CONFIGURATION',
  SELLER_ROLE_MISSING: 'SELLER_ROLE_MISSING',
  SELLER_ROLE_NOT_SELLER: 'SELLER_ROLE_NOT_SELLER',
  ROLE_KEYS_MISSING: 'ROLE_KEYS_MISSING',
  INVALID_OFFER_TRUST: 'INVALID_OFFER_TRUST',
  INVALID_SIGNED_OFFER: 'INVALID_SIGNED_OFFER',
  LEGACY_LOCAL_LAYOUT: 'LEGACY_LOCAL_LAYOUT',
  PUBLIC_SEQUENCE_UNAVAILABLE: 'PUBLIC_SEQUENCE_UNAVAILABLE',
  IDENTITY_STATE_UNAVAILABLE: 'IDENTITY_STATE_UNAVAILABLE',
  SELLER_REGISTRATION_STATE_UNAVAILABLE:
    'SELLER_REGISTRATION_STATE_UNAVAILABLE',
  SELLER_REGISTRATION_FUNDS_REQUIRED: 'SELLER_REGISTRATION_FUNDS_REQUIRED',
  SELLER_REGISTRATION_SIMULATION_FAILED:
    'SELLER_REGISTRATION_SIMULATION_FAILED',
  DISCOVERY_PUBLISH_FAILED: 'DISCOVERY_PUBLISH_FAILED',
  INVALID_PRICE: 'INVALID_PRICE',
  RECEIPT_STORAGE_UNAVAILABLE: 'RECEIPT_STORAGE_UNAVAILABLE',
  RECEIPT_STORAGE_FULL: 'RECEIPT_STORAGE_FULL',
  CREDIT_BUDGET_FAILED: 'CREDIT_BUDGET_FAILED',
  PROMO_REDEMPTIONS_UNAVAILABLE: 'PROMO_REDEMPTIONS_UNAVAILABLE',
  PROMO_BATCHES_LIMIT_REACHED: 'PROMO_BATCHES_LIMIT_REACHED',
  PROMO_BATCHES_UNAVAILABLE: 'PROMO_BATCHES_UNAVAILABLE',
  // config.toml at seller startup; `pnpm gyblos config validate` explains file problems.
  NODE_CONFIG_INVALID: 'NODE_CONFIG_INVALID',
  SELLER_SETTING_UNSUPPORTED: 'SELLER_SETTING_UNSUPPORTED',
  SELLER_TLS_INVALID: 'SELLER_TLS_INVALID',
  SELLER_HTTPS_OFFLINE: 'SELLER_HTTPS_OFFLINE',
  SELLER_OFFER_MODEL_UNSUPPORTED: 'SELLER_OFFER_MODEL_UNSUPPORTED',
  SELLER_OFFER_ENGINE_UNSUPPORTED: 'SELLER_OFFER_ENGINE_UNSUPPORTED',
  SELLER_OFFER_REASONING_UNSUPPORTED: 'SELLER_OFFER_REASONING_UNSUPPORTED',
  // The variable an offer's api_key_env names is unset or empty.
  SELLER_OFFER_API_KEY_MISSING: 'SELLER_OFFER_API_KEY_MISSING',
  // api_key_env names a Gyblos variable or the relay token's, which must never go to a provider.
  SELLER_OFFER_API_KEY_UNSAFE: 'SELLER_OFFER_API_KEY_UNSAFE',
  SELLER_OFFERS_MISSING: 'SELLER_OFFERS_MISSING',
  SELLER_PAID_EXECUTION_UNAVAILABLE: 'SELLER_PAID_EXECUTION_UNAVAILABLE',
  // The payment server pays to its own fee payer, charges another fee or uses another network.
  SELLER_PAYMENT_DESCRIPTION_INVALID: 'SELLER_PAYMENT_DESCRIPTION_INVALID',
  // A paid offer on a seller role set up without a payout and payment keys.
  SELLER_PAYMENT_ROLE_MISSING: 'SELLER_PAYMENT_ROLE_MISSING',
  SELLER_PAYMENT_NETWORK_MISMATCH: 'SELLER_PAYMENT_NETWORK_MISMATCH',
  // The payout, fee treasury or fee payer token account is missing and could not be created, so a
  // claim would pay that share to the payment program: paid selling stays off.
  SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE: 'SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE',
  // The Iroh endpoint did not come online (no relay within 30 s): a refused relay token or no network.
  SELLER_RELAY_OFFLINE: 'SELLER_RELAY_OFFLINE',
  SELLER_MEMORY_HEADROOM: 'SELLER_MEMORY_HEADROOM',
  SELLER_ENGINE_WARMUP_FAILED: 'SELLER_ENGINE_WARMUP_FAILED',
  // The buyer role's RPC does not serve devnet, so paid buying refuses to start.
  BUYER_PAYMENT_NETWORK_MISMATCH: 'BUYER_PAYMENT_NETWORK_MISMATCH',
  // The buyer wallet key is missing, unreadable or not the one role.json names.
  BUYER_PAYMENT_KEY_INVALID: 'BUYER_PAYMENT_KEY_INVALID',
  BUYER_RUNTIME_UNAVAILABLE: 'BUYER_RUNTIME_UNAVAILABLE',
} as const;
export type NodeErrorCode =
  (typeof NODE_ERROR_CODES)[keyof typeof NODE_ERROR_CODES];

// `gyblos doctor` check names and static result codes; startup codes are reused verbatim.
export const DOCTOR_CHECKS = {
  CONFIG: 'config',
  HOME: 'home',
  ROLE: 'role',
  KEYS: 'keys',
  SEQUENCE: 'sequence',
  TOKENIZER: 'tokenizer',
  ENGINE: 'engine',
  CAPACITY: 'capacity',
  RELAYS: 'relays',
  TLS: 'tls',
  // Only for a seller with paid offers.
  PAYMENTS: 'payments',
  CREDITS: 'credits',
  // Only with --online and a discovery index to compare against.
  CLOCK: 'clock',
} as const;
export type DoctorCheckName =
  (typeof DOCTOR_CHECKS)[keyof typeof DOCTOR_CHECKS];
export const DOCTOR_STATUS = { OK: 'OK', WARN: 'WARN', FAIL: 'FAIL' } as const;
export type DoctorStatus = (typeof DOCTOR_STATUS)[keyof typeof DOCTOR_STATUS];
export const DOCTOR_CODES = {
  READY: 'READY',
  ROLE_MISSING: 'ROLE_MISSING',
  ROLE_NOT_SELLER: 'ROLE_NOT_SELLER',
  KEYS_MISSING: 'KEYS_MISSING',
  KEY_PERMISSIONS: 'KEY_PERMISSIONS',
  SEQUENCE_LOCK_PRESENT: 'SEQUENCE_LOCK_PRESENT',
  TOKENIZER_UNAVAILABLE: NODE_ERROR_CODES.TOKENIZER_UNAVAILABLE,
  NOT_CHECKED: 'NOT_CHECKED',
  // A token account a paid claim pays into is missing; startup creates it.
  PAYMENT_ACCOUNTS_MISSING: 'PAYMENT_ACCOUNTS_MISSING',
  // The RPC could not say whether those token accounts exist.
  PAYMENT_ACCOUNTS_UNCHECKED: 'PAYMENT_ACCOUNTS_UNCHECKED',
  // One of those token accounts can never receive a payout (frozen, say); startup refuses it.
  PAYMENT_ACCOUNTS_UNUSABLE: 'PAYMENT_ACCOUNTS_UNUSABLE',
  // The fee payer holds less than the recommended balance for startup and channel transactions.
  FEE_PAYER_UNFUNDED: 'FEE_PAYER_UNFUNDED',
  FEE_PAYER_RENT: 'FEE_PAYER_RENT',
  CREDITS_NOT_ACCEPTED: 'CREDITS_NOT_ACCEPTED',
  // Every offer's usage is declared by its provider, so no tokenizer is loaded.
  NOT_NEEDED: 'NOT_NEEDED',
  // A remote engine is called only with --online.
  REMOTE_ENGINE_NOT_CHECKED: 'REMOTE_ENGINE_NOT_CHECKED',
  ENGINE_LIMIT_LOWER: 'ENGINE_LIMIT_LOWER',
  CGROUP_V2_REQUIRED: 'CGROUP_V2_REQUIRED',
  // This clock differs from the discovery index's by more than DOCTOR_CLOCK.warnMs.
  CLOCK_SKEWED: 'CLOCK_SKEWED',
  // The discovery index did not answer with its time, or answered too slowly to measure it.
  CLOCK_UNCHECKED: 'CLOCK_UNCHECKED',
  CHECK_FAILED: 'DOCTOR_CHECK_FAILED',
} as const;
// Devnet SOL the fee payer should hold for token accounts and channel transactions. The minimum is a
// warning threshold, not the cost of creating the token accounts.
export const FEE_PAYER_FUNDING = {
  minimumLamports: 10_000_000n,
  minimumSol: '0.01',
  suggestedSol: '0.05',
} as const;
// Buyers and the index accept a record issued at most CONTROL_LIMITS.clockSkewMs ahead of their clock;
// doctor warns well before that. With the header's 1 s resolution and at most 1 s of round trip, a
// clock reported within warnMs is at most 4 s off.
export const DOCTOR_CLOCK = {
  warnMs: 2000,
  dateResolutionMs: 1000,
  maxRoundTripMs: 1000,
  timeoutMs: 5000,
} as const;
export type DoctorCode = (typeof DOCTOR_CODES)[keyof typeof DOCTOR_CODES];

// Iroh secret key length stored in a role's node.key.
export const NODE_KEY_BYTES = 32;
export const NODE_CONFIGURATION_LIMITS = {
  stringCharacters: 2048,
  nodeIdHexCharacters: 64,
} as const;

export const PUBLIC_SEQUENCE = { schemaVersion: 1, maxBytes: 2048 } as const;

export const SELLER_PUBLIC_RECORDS = {
  catalogMs: 60_000,
  renewBeforeMs: 20_000,
} as const;

export const SELLER_PUBLICATION_STATES = {
  IDLE: 'idle',
  RUNNING: 'running',
  DEGRADED: 'degraded',
  STOPPED: 'stopped',
} as const;
export type SellerPublicationState =
  (typeof SELLER_PUBLICATION_STATES)[keyof typeof SELLER_PUBLICATION_STATES];

// Private engine observations; values preserve the startup diagnostic record contract.
export const READINESS_STATUSES = {
  PASSED: 'passed',
  FAILED: 'failed',
} as const;
export const READINESS_REASONS = {
  READY: 'ready',
  MEMORY_OBSERVATION_FAILED: 'memory-observation-failed',
  INSUFFICIENT_HEADROOM: 'insufficient-headroom',
  WARMUP_FAILED: 'warmup-failed',
  WARMUP_TIMEOUT: 'warmup-timeout',
} as const;

// config.toml (GYB-DOC-026): schema version, closed vocabularies, bounds and static issue codes. The
// file never holds secrets; it names environment variables instead.
export const NODE_CONFIG_VERSION = 1;
export const NODE_CONFIG_FILENAME = 'config.toml';
// The `status` values the seller daemon writes to its status.json; `gyblos seller status` reads them.
export const SELLER_DAEMON_STATES = {
  STARTING: 'starting',
  WAITING: 'waiting',
  READY: 'ready',
  // Startup threw; status.json keeps the phase and, for a NodeError, its static code.
  FAILED: 'failed',
} as const;

const EVERY_OPTION = Object.values(REQUEST_OPTIONS);
const NOT_APPLIED_BY_OLLAMA: readonly RequestOption[] = [
  REQUEST_OPTIONS.JSON_WITH_TOOLS,
  REQUEST_OPTIONS.PARALLEL_TOOL_CALLS,
];
const APPLIED_BY_OLLAMA = EVERY_OPTION.filter(
  (name) => !NOT_APPLIED_BY_OLLAMA.includes(name),
);
export const ENGINE_REQUEST_OPTIONS = {
  [ENGINE_KINDS.OLLAMA]: {
    accepted: APPLIED_BY_OLLAMA,
    byDefault: APPLIED_BY_OLLAMA,
  },
  [ENGINE_KINDS.OPENAI]: { accepted: EVERY_OPTION, byDefault: [] },
  [ENGINE_KINDS.ANTHROPIC]: {
    accepted: [
      REQUEST_OPTIONS.TEMPERATURE,
      REQUEST_OPTIONS.TOP_P,
      REQUEST_OPTIONS.PARALLEL_TOOL_CALLS,
      REQUEST_OPTIONS.JSON_SCHEMA,
      REQUEST_OPTIONS.JSON_WITH_TOOLS,
    ],
    byDefault: [],
  },
} as const satisfies Record<
  EngineKind,
  {
    accepted: readonly RequestOption[];
    byDefault: readonly RequestOption[];
  }
>;

export const OFFER_CURRENCIES = { USDC: 'USDC' } as const;
export type OfferCurrency =
  (typeof OFFER_CURRENCIES)[keyof typeof OFFER_CURRENCIES];

// Docker Desktop's alias for the host; like loopback, it may serve a local engine over plain HTTP.
export const DOCKER_HOST_ALIAS = 'host.docker.internal';

// Declared metering reserves a prompt's UTF-8 bytes (never fewer than its tokens) plus room for the
// provider's chat template, which the seller cannot see. A provider that counts more input than that is
// not charged the difference. Tokens are assumed no longer than maxTokenBytes on average (a heuristic:
// some vocabularies hold longer whitespace or rule tokens), so text of that many bytes per token is a
// floor the provider's output count must reach and a bound a stream must stay within.
export const FREE_METERING = {
  declaredTemplateTokens: DECLARED_ESTIMATE.templateTokens,
  declaredMaxTokenBytes: DECLARED_ESTIMATE.mostBytesPerToken,
} as const;

export const DECLARED_INPUT_TEMPLATE = {
  conversationTokens: INPUT_RESERVE.conversationTokens,
  messageTokens: INPUT_RESERVE.messageTokens,
  callTokens: 32,
  argumentTokens: 6,
  toolTokens: 64,
  escapedLetterTokens: 6,
} as const;
export const DECLARED_INPUT_SLIGHT_EXCESS = {
  tokens: 2048,
  limitDivisor: 8,
} as const;

export const STOPPED_ENGINE_GRACE_MS = 250;
export const ANSWER_PULSE_MS = 30_000;
export const ANSWER_ENDING_MS = 10_000;

export const BUYER_STOP = {
  noticeMs: 1000,
  retryMs: 50,
  retryMaxMs: 1000,
  settleMs: 5000,
} as const;

export const DECLARED_LEARNING = {
  unitsPerToken: 5,
  minUnitsPerToken: 2,
  maxUnitsPerToken: 5.5,
  minSampleUnits: 200,
  memoryUnits: 200_000,
  maxBuyers: 64,
  lastAsciiCode: 0x7f,
  firstWideCode: 0x2e80,
} as const;

export const NODE_CONFIG_LIMITS = {
  fileBytes: 64 * 1024,
  maxDepth: 8,
  maxOffers: 32,
  maxRelays: 8,
  envNameCharacters: 128,
  upstreamModelCharacters: 256,
  // A remote engine's context size, which its API does not report (config.toml engine.context_tokens).
  minContextTokens: 1_024,
  maxContextTokens: 2_000_000,
  // Price per million tokens: at most 9999 USDC, with USDC's 6 decimal places once trailing zeros are dropped.
  priceIntegerDigits: 4,
  priceFractionDigits: 6,
  maxTokenCap: 1_000_000_000_000,
  maxPort: 65_535,
  // Unknown keys are named in an issue path only when they look like ordinary identifiers.
  echoedKeyCharacters: 64,
  // A name at least this long with a digit-bearing alphanumeric run of tokenRunCharacters looks like a
  // pasted credential: refused as an env name, redacted as an echoed key.
  tokenLikeCharacters: 24,
  tokenRunCharacters: 16,
} as const;

export const DUAL_ROUTE_BUDGET_PARTS = 3;
export const SELLER_TRANSPORT_MODES = {
  IROH: 'iroh',
  HTTPS: 'https',
  BOTH: 'both',
} as const;
export type SellerTransportMode =
  (typeof SELLER_TRANSPORT_MODES)[keyof typeof SELLER_TRANSPORT_MODES];

export const SELLER_HTTPS = {
  host: '127.0.0.1',
  port: 8443,
  certificateBytes: 128 * 1024,
  keyBytes: 16 * 1024,
} as const;

export const SELLER_LIMIT_CEILINGS = {
  maxConcurrentRequests: BATCH_SESSION_DEFAULTS.maxActiveRequests,
  maxConnections: 64,
  requestsPerMinute: 120,
  globalRequestsPerMinute: 1024,
  maxFreeBuyersPerDay: 65_536,
  maxSessions: BATCH_SESSION_DEFAULTS.maxSessions,
  sessionWindow: BATCH_SESSION_DEFAULTS.maxActiveRequests,
} as const;

export const POOL_CONNECTIONS_PER_SLOT = 4;
export const MIN_CONNECTIONS_PER_SLOT = 3;
export const OPERATIONS_PER_SLOT = 2;

// config.toml prices are USDC per million tokens; protocol v2 will charge atomic units (10^-6 USDC) per
// million tokens, so the conversion is exact.
export const USDC_ATOMIC_UNITS_PER_USDC = 1_000_000n;

export const NODE_CONFIG_ISSUE_CODES = {
  TOML_SYNTAX: 'TOML_SYNTAX',
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  FILE_UNREADABLE: 'FILE_UNREADABLE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  UNKNOWN_KEY: 'UNKNOWN_KEY',
  MISSING_KEY: 'MISSING_KEY',
  WRONG_TYPE: 'WRONG_TYPE',
  INVALID_VALUE: 'INVALID_VALUE',
  UNSUPPORTED_VERSION: 'UNSUPPORTED_VERSION',
  INVALID_ADDRESS: 'INVALID_ADDRESS',
  INVALID_URL: 'INVALID_URL',
  INSECURE_URL: 'INSECURE_URL',
  INVALID_ENV_NAME: 'INVALID_ENV_NAME',
  INLINE_SECRET: 'INLINE_SECRET',
  DUPLICATE_VALUE: 'DUPLICATE_VALUE',
  TOO_MANY: 'TOO_MANY',
  UNKNOWN_MODEL: 'UNKNOWN_MODEL',
  NON_CANONICAL_DECIMAL: 'NON_CANONICAL_DECIMAL',
  PRICE_OUT_OF_RANGE: 'PRICE_OUT_OF_RANGE',
  PRICE_ZERO: 'PRICE_ZERO',
  PRICING_CONFLICT: 'PRICING_CONFLICT',
  PRICING_MISSING: 'PRICING_MISSING',
  INVALID_CAP: 'INVALID_CAP',
  RELAY_ONLY_CONFLICT: 'RELAY_ONLY_CONFLICT',
  TRANSPORT_CONFLICT: 'TRANSPORT_CONFLICT',
  // A [limits] value outside its range, or a request budget that cannot cover every connection.
  INVALID_LIMIT: 'INVALID_LIMIT',
  // A catalog model with verified levels (protocol MODEL_CATALOG) does not support the listed level.
  REASONING_UNSUPPORTED: 'REASONING_UNSUPPORTED',
  REMOVED_KEY: 'REMOVED_KEY',
  REASONING_NEEDS_THINKING: 'REASONING_NEEDS_THINKING',
} as const;
export type NodeConfigIssueCode =
  (typeof NODE_CONFIG_ISSUE_CODES)[keyof typeof NODE_CONFIG_ISSUE_CODES];

export const NODE_CONFIG_WARNING_CODES = {
  // A switch variable holds something other than 1 or 0; today's reader treats it as off.
  ENV_SWITCH_NOT_STRICT: 'ENV_SWITCH_NOT_STRICT',
  // An offer's reasoning levels cannot be checked: a custom model or a catalog model without verified levels.
  REASONING_UNVERIFIED: 'REASONING_UNVERIFIED',
  // An offer still marks as custom a model the catalog now lists; it is served as the catalog model.
  CUSTOM_MODEL_NOW_IN_CATALOG: 'CUSTOM_MODEL_NOW_IN_CATALOG',
} as const;
export type NodeConfigWarningCode =
  (typeof NODE_CONFIG_WARNING_CODES)[keyof typeof NODE_CONFIG_WARNING_CODES];

// Precedence, highest first: CLI flags, GYBLOS_* environment, config.toml, built-in defaults.
export const NODE_CONFIG_SOURCES = {
  FLAG: 'flag',
  ENV: 'env',
  FILE: 'file',
  DEFAULT: 'default',
} as const;
export type NodeConfigSource =
  (typeof NODE_CONFIG_SOURCES)[keyof typeof NODE_CONFIG_SOURCES];

export const NODE_SETTINGS = {
  NETWORK: 'network',
  HOME: 'home',
  RPC_URL: 'rpcUrl',
  PAYOUT_WALLET: 'payoutWallet',
  RELAY_URLS: 'relayUrls',
  RELAY_TOKEN_ENV: 'relayTokenEnv',
  RELAY_ONLY: 'relayOnly',
  IROH_BIND: 'irohBind',
  IROH_EXTERNAL_ADDRESS: 'irohExternalAddress',
  BUYER_RELAY_ONLY: 'buyerRelayOnly',
  DISCOVERY_PUBLISH: 'discoveryPublish',
  DISCOVERY_URL: 'discoveryUrl',
  TELEMETRY_FILE: 'telemetryFile',
  OFFERS: 'offers',
} as const;

export type ConfigurationSetting =
  typeof NODE_SETTINGS.RPC_URL | typeof NODE_ENVIRONMENT.rpcUrl;
export type NodeSettingKey = (typeof NODE_SETTINGS)[keyof typeof NODE_SETTINGS];

// Future CLI flag spellings for each overridable setting; the resolver names them in explanations.
export const NODE_CONFIG_FLAGS = {
  home: '--home',
  rpcUrl: '--rpc-url',
  payoutWallet: '--payout-wallet',
  relayUrls: '--relay',
  relayOnly: '--relay-only',
  irohBind: '--iroh-bind',
  irohExternalAddress: '--iroh-external-addr',
  buyerRelayOnly: '--buyer-relay-only',
  discoveryPublish: '--discovery-publish',
  discoveryUrl: '--discovery-url',
} as const;

// A registry binding the buyer just read is reused for this long instead of reading it again for every
// candidate and request: public devnet RPCs rate-limit the repeated reads, which turned every seller
// unverified on a buyer's second request. The reuse is re-evaluated against the durable state each time;
// after it expires, an outage excludes the seller and previously unseen revocations are checked again.
export const BUYER_IDENTITY = {
  freshLookupMs: 300_000,
  maxFreshLookupMs: 3_600_000,
  refreshLeadMs: 60_000,
  retryWaitsMs: [500, 1500],
  retryMs: 3000,
} as const;

// Durable identity floors are never evicted; full stores fail closed.
export const IDENTITY_STATE = {
  schemaVersion: 1,
  maxRows: 1024,
  maxBytes: 1024 * 1024,
} as const;

// Receipt retention and best-effort work are bounded independently from inference and payment state.
export const RECEIPT_STORAGE = {
  schemaVersion: 1,
  maxEntries: 256,
  maxBytes: 1_048_576,
  retentionMs: 604_800_000,
} as const;
// Pending bodies reserve room for the buyer half; uploaded history retains the existing small bounds.
export const RECEIPT_UPLOAD = {
  schemaVersion: 2,
  maxPendingEntries: 16_384,
  maxPendingBytes: 67_108_864,
  reservedEntryBytes: 4096,
  reservedSplitEntryBytes: 8192,
  maxLogBytes: 134_217_728,
  compactAfterBytes: 65_536,
  compactionRatio: 2,
  pageSize: 50,
  maxPageSize: 256,
} as const;
// In-memory telemetry events awaiting upload. A restart loses at most this many observations.
export const OBSERVATION_BUFFER = {
  capacity: 5000,
} as const;
// One upload attempt's outcome; drives the uploader's next delay. Not a wire value.
export const RECEIPT_UPLOADER_OUTCOMES = {
  IDLE: 'idle',
  UPLOADED: 'uploaded',
  RETRY: 'retry',
  REJECTED: 'rejected',
} as const;
export type ReceiptUploaderOutcome =
  (typeof RECEIPT_UPLOADER_OUTCOMES)[keyof typeof RECEIPT_UPLOADER_OUTCOMES];
// Collector HTTP replies the uploader acts on (apps/metrics-collector wire values).
export const RECEIPT_UPLOADER_HTTP = {
  ok: 200,
  badRequest: 400,
  conflict: 409,
  serverError: 500,
  staleCode: 'STALE_UPLOAD',
  hexRadix: 16,
  payloadTooLarge: 413,
  tooManyRequests: 429,
} as const;
// Client errors that mean "try later" (replay or clock, size, rate), not invalid content.
export const RECEIPT_UPLOADER_RETRYABLE: ReadonlySet<number> = new Set([
  RECEIPT_UPLOADER_HTTP.conflict,
  RECEIPT_UPLOADER_HTTP.payloadTooLarge,
  RECEIPT_UPLOADER_HTTP.tooManyRequests,
]);

export const RECEIPT_WORK = {
  sellerSlotMs: 500,
  buyerMs: 2000,
  retryMs: 40,
  attempts: 3,
} as const;

// Startup owns only its configured file sink and bounds shutdown independently of inference.
export const LOCAL_TELEMETRY = { closeMs: 5000 } as const;

// How long a role's RPC may take to say which chain it serves before paid startup refuses it.
export const GENESIS_READ_MS = 10000;

// Buyer orchestration values shared by every host, with no process or network actions.
export const BUYER_PAYMENT_REVIEW = {
  offsetsMs: [0, 2000, 6000],
  acceptedMs: 500,
  busySellerMs: 1000,
  deadlineMs: 10000,
  followUpMs: 15000,
  followUpReadFailures: 3,
  followUpFastForMs: 300000,
  followUpMaxMs: 300000,
  concurrency: 4,
} as const;
export const BUYER_PAID_TIMEOUTS = {
  requestMs: 180000,
  receiptMs: 30000,
} as const;
// The paid buyer's own refusals, before any payment.
export const PAID_BUYER_CODES = {
  TOKENIZER: BUYER_API.TOKENIZER_UNAVAILABLE,
  // An earlier channel still needs recovery.
  UNRESOLVED: 'PAID_BUYER_UNRESOLVED_PAYMENT',
  UNAVAILABLE: 'PAID_BUYER_NO_OFFER',
  // Paid sellers serve a single user message; anything else is refused before paying.
  UNSUPPORTED: 'PAID_BUYER_UNSUPPORTED_INPUT',
  // Another paid request is still running in this buyer.
  BUSY: 'PAID_BUYER_BUSY',
  // The request did not carry the endpoint's bearer token.
  UNAUTHORIZED: 'PAID_BUYER_UNAUTHORIZED',
  PAYER_LOCKED: 'PAID_BUYER_PAYER_LOCKED',
  INSUFFICIENT_WALLET_BALANCE: 'INSUFFICIENT_WALLET_BALANCE',
  BALANCE_FREEING: 'PAID_BUYER_BALANCE_FREEING',
  SELLER_PAUSED: 'PAID_BUYER_SELLER_PAUSED',
  SELLER_STOPPED: 'PAID_BUYER_SELLER_STOPPED',
} as const;
export type PaidBuyerCode =
  (typeof PAID_BUYER_CODES)[keyof typeof PAID_BUYER_CODES];
// How the buyer judges a paid request once the signed open reached the seller.
export const PAID_VERDICTS = {
  // The chain shows the settlement the buyer's own count expects.
  SETTLED: 'settled',
  // The seller's claim is still being confirmed; reconciliation decides.
  PENDING: 'pending',
  // The seller says its claim lapsed; reconciliation confirms nothing was charged.
  LAPSED: 'lapsed',
  // The seller claims more or less than the buyer's own count.
  DISPUTED: 'disputed',
  // The settlement could not be confirmed on chain now; reconciliation checks it.
  UNVERIFIED: 'unverified',
  // The seller refused after receiving the signed open, which it could still land.
  REFUSED: 'refused',
  // The request stopped before any terminal arrived, after the signed open was sent.
  INTERRUPTED: 'interrupted',
} as const;
export type PaidVerdict = (typeof PAID_VERDICTS)[keyof typeof PAID_VERDICTS];
export const SESSION_VERDICTS = { APPROVED: 'approved' } as const;

// Durable seller registration state is private and limited to one active identity.
export const SELLER_REGISTRATION_STATE = {
  version: 1,
  maxBytes: 8192,
  secretBytes: 64,
} as const;

export const BUYER_CHANNEL_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'settle-interrupted',
  phase: 'cleanup',
  code: 'INTERRUPTED_CHANNEL_CLOSE_UNCONFIRMED',
} as const;

export const BUYER_APPROVAL_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'approve-answer',
  phase: 'send',
  code: 'ANSWER_APPROVAL_PENDING',
} as const;

export const BUYER_ADMISSION_DIAGNOSTICS = {
  component: BUYER_CHANNEL_DIAGNOSTICS.component,
  operation: 'release-unsent',
  phase: 'cleanup',
  code: 'UNSENT_RESERVATION_RETAINED',
} as const;

export const BUYER_SELLER_PROOF_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'seller-proof',
  phase: 'verify',
  code: 'SELLER_PROOF_UNREACHABLE',
} as const;

export const OVERBILLED_KINDS = {
  SLIGHT: 'slight',
  INFLATED: 'inflated',
  IMPOSSIBLE: 'impossible',
} as const;
export type OverbilledKind =
  (typeof OVERBILLED_KINDS)[keyof typeof OVERBILLED_KINDS];

export const BUYER_OVERBILLED_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'declared-usage',
  phase: 'verify',
  code: 'DECLARED_USAGE_OVERBILLED',
  level: DIAGNOSTIC_LEVELS.WARN,
  outcome: DIAGNOSTIC_OUTCOMES.SUCCESS,
} as const;

export const BUYER_EXPIRED_CHANNEL_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'return-expired',
  phases: { RECONCILE: 'reconcile', WITHDRAW: 'withdraw' },
  codes: {
    RECONCILE_FAILED: 'EXPIRED_CHANNEL_RECONCILE_FAILED',
    WITHDRAW_FAILED: 'EXPIRED_CHANNEL_WITHDRAW_FAILED',
  },
} as const;

export const BUYER_RECHARGE_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'recharge',
  phases: { SEND: 'send', SETTLE: 'settle' },
  codes: {
    FAILED: 'CHANNEL_RECHARGE_FAILED',
    UNSETTLED: 'CHANNEL_RECHARGE_UNSETTLED',
  },
} as const;
export const BUYER_IDLE_DEPOSIT_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'free-idle-deposit',
  phases: { CLOSE: 'close', REFUSAL: 'refusal' },
  codes: {
    CLOSE_FAILED: 'IDLE_DEPOSIT_CLOSE_FAILED',
    CLOSE_UNSETTLED: 'IDLE_DEPOSIT_CLOSE_UNSETTLED',
  },
} as const;

export const BUYER_PREVIOUS_CLOSE_DIAGNOSTICS = {
  component: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.component,
  operation: 'finish-previous-close',
  phases: { CLOSE: BUYER_IDLE_DEPOSIT_DIAGNOSTICS.phases.CLOSE },
  codes: { UNFINISHED: 'PREVIOUS_CLOSE_UNFINISHED' },
} as const;

export const BUYER_CHANNEL_STATES = {
  OPENING: 'opening',
  OPEN: 'open',
  RECHARGING: 'recharging',
  EXPIRING: 'expiring',
  EXPIRED: 'expired',
  RETURNING: 'returning',
  CLOSED: 'closed',
  UNCERTAIN: 'uncertain',
} as const;
export type BuyerChannelState =
  (typeof BUYER_CHANNEL_STATES)[keyof typeof BUYER_CHANNEL_STATES];
export const BUYER_POOL_REFUSAL = {
  PENDING: 'pending',
  SELLER_CHANNEL: 'seller-channel',
  LIMIT: 'limit',
} as const;
export type BuyerPoolRefusal =
  (typeof BUYER_POOL_REFUSAL)[keyof typeof BUYER_POOL_REFUSAL];
export const BUYER_CHANNEL_CAUSES = {
  UNCERTAIN_REQUEST: 'uncertain-request',
  SESSION_CLOSED: 'session-closed',
  CHANNEL_OPENING: 'channel-opening',
  CHANNEL_CLOSING: 'channel-closing',
  WITHDRAW_WINDOW: 'withdraw-window-elapsed',
  CHANNEL_EXPIRED: 'channel-expired',
  EXPIRING_WINDOW: 'expiring-window',
  CHANNEL_RECHARGING: 'channel-recharging',
  CHANNEL_LIVE: 'channel-live',
} as const;
export type BuyerChannelCause =
  (typeof BUYER_CHANNEL_CAUSES)[keyof typeof BUYER_CHANNEL_CAUSES];
export const BUYER_CHANNEL_VIEW_TRANSITIONS: readonly {
  from: readonly BuyerChannelState[] | 'any';
  cause: BuyerChannelCause;
  to: BuyerChannelState;
}[] = [
  {
    from: 'any',
    cause: BUYER_CHANNEL_CAUSES.UNCERTAIN_REQUEST,
    to: BUYER_CHANNEL_STATES.UNCERTAIN,
  },
  {
    from: 'any',
    cause: BUYER_CHANNEL_CAUSES.SESSION_CLOSED,
    to: BUYER_CHANNEL_STATES.CLOSED,
  },
  {
    from: 'any',
    cause: BUYER_CHANNEL_CAUSES.CHANNEL_OPENING,
    to: BUYER_CHANNEL_STATES.OPENING,
  },
  {
    from: 'any',
    cause: BUYER_CHANNEL_CAUSES.CHANNEL_CLOSING,
    to: BUYER_CHANNEL_STATES.RETURNING,
  },
  {
    from: [
      BUYER_CHANNEL_STATES.OPEN,
      BUYER_CHANNEL_STATES.EXPIRING,
      BUYER_CHANNEL_STATES.EXPIRED,
    ],
    cause: BUYER_CHANNEL_CAUSES.WITHDRAW_WINDOW,
    to: BUYER_CHANNEL_STATES.RETURNING,
  },
  {
    from: [BUYER_CHANNEL_STATES.OPEN, BUYER_CHANNEL_STATES.EXPIRING],
    cause: BUYER_CHANNEL_CAUSES.CHANNEL_EXPIRED,
    to: BUYER_CHANNEL_STATES.EXPIRED,
  },
  {
    from: [BUYER_CHANNEL_STATES.OPEN],
    cause: BUYER_CHANNEL_CAUSES.EXPIRING_WINDOW,
    to: BUYER_CHANNEL_STATES.EXPIRING,
  },
  {
    from: [BUYER_CHANNEL_STATES.OPEN],
    cause: BUYER_CHANNEL_CAUSES.CHANNEL_RECHARGING,
    to: BUYER_CHANNEL_STATES.RECHARGING,
  },
  {
    from: [
      BUYER_CHANNEL_STATES.OPENING,
      BUYER_CHANNEL_STATES.RECHARGING,
      BUYER_CHANNEL_STATES.OPEN,
    ],
    cause: BUYER_CHANNEL_CAUSES.CHANNEL_LIVE,
    to: BUYER_CHANNEL_STATES.OPEN,
  },
];
export const BUYER_CHANNEL_LISTING = { expiringMs: 10 * 60 * 1000 } as const;

export const BUYER_CHANNEL_USAGE = {
  version: 1,
  maxModels: 8,
  maxBytes: 4096,
} as const;

export const BUYER_CHANNEL_USAGE_DIAGNOSTICS = {
  component: 'buyer-channel',
  operation: 'record-usage',
  phases: { WRITE: 'write' },
  codes: { WRITE_FAILED: 'CHANNEL_USAGE_WRITE_FAILED' },
} as const;

export const BUYER_KEY_LEDGER_DIAGNOSTICS = {
  component: 'buyer-key-ledger',
  operation: 'persist',
  phase: 'write',
  code: 'BUYER_KEY_LEDGER_WRITE_FAILED',
} as const;

export const BUYER_WITHDRAW_DIAGNOSTICS = {
  component: 'buyer-withdraw',
  operation: 'withdraw',
  setupPhase: 'setup',
  unknownCode: 'BUYER_WITHDRAW_FAILED',
} as const;
// Bounded private delegated-key ledger; it never contains inference content or signed payments.
export const BUYER_API_KEY_STORAGE = {
  MAX_BYTES: 262144,
  MAX_RECEIPTS: 128,
} as const;

// Local diagnostics for failed seller payment-channel operations (`gyblos logs`). Codes come only from
// these catalogs, never from error text.
export const SELLER_LISTENER_DIAGNOSTICS = {
  component: 'seller-transport',
  operation: 'listen',
  startup: 'startup',
  runtime: 'runtime',
  cleanup: 'cleanup',
  cleanupCode: 'SELLER_LISTENER_CLEANUP_FAILED',
} as const;

export const SELLER_CHANNEL_DIAGNOSTICS = {
  component: 'seller-channel',
  resumeBlock: 'resume-block',
  topUp: 'top-up',
  phase: 'exchange',
  modelPhase: 'model',
  streamPhase: 'stream',
  writerPhase: 'writer',
  // No catalog code was found: the cause stays unknown rather than guessed.
  unknownCode: 'SELLER_CHANNEL_FAILED',
  // A failed opening could not release its never-funded channel, so the buyer stays blocked.
  releaseFailedCode: 'SELLER_OPENING_RELEASE_FAILED',
  unbilledReleaseFailedCode: 'SELLER_UNBILLED_RELEASE_FAILED',
  chainStaleCode: 'SELLER_CHAIN_STALE',
  undeliveredUnbilledCode: 'SELLER_UNDELIVERED_OUTPUT_UNBILLED',
} as const;
export const CACHED_INPUT = {
  version: 1,
  days: 7,
  dayMs: 86_400_000,
  maxBytes: 512 * 1024,
} as const;
export const EARNINGS = {
  version: 1,
  days: CACHED_INPUT.days,
  dayMs: CACHED_INPUT.dayMs,
  maxRows: CACHED_INPUT.days * NODE_CONFIG_LIMITS.maxOffers,
  maxBytes: 256 * 1024,
  maxDigits: 40,
  precision: 12,
  marginPrecision: 2,
  basisPoints: 10_000n,
} as const;
export const EARNINGS_DIAGNOSTICS = {
  component: 'seller-earnings',
  operation: 'record',
  phases: { read: 'read', write: 'write', sample: 'sample' },
  codes: {
    read: 'SELLER_EARNINGS_READ_FAILED',
    write: 'SELLER_EARNINGS_WRITE_FAILED',
    sample: 'SELLER_EARNINGS_SAMPLE_FAILED',
  },
} as const;
export const CACHED_INPUT_DIAGNOSTICS = {
  component: 'seller-cached-input',
  operation: 'record',
  phase: 'write',
  code: 'SELLER_CACHED_INPUT_WRITE_FAILED',
} as const;
export const SELLER_ENGINE_FAILURE = Symbol.for('gyblos.seller.engineFailure');
export const SELLER_UNBILLED_RELEASE_FAILED = Symbol.for(
  'gyblos.seller.unbilledReleaseFailed',
);
export const OPENING_PROGRESS_PHASES = {
  OPENING: 'opening',
} as const;

export const PROMOTION_DIAGNOSTICS = {
  component: 'seller-credit',
  operation: 'budget',
  phases: ['persist', 'release'],
  codes: [NODE_ERROR_CODES.CREDIT_BUDGET_FAILED, 'CREDIT_BUDGET_UNLOCK_FAILED'],
} as const;
