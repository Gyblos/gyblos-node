// Inference prices, recount tolerance, offer id and lifetime, and the charge-anomaly and done-reason codes.
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

export const PRICES = { inputAtomic: '1', outputAtomic: '2' } as const;

// Fixed before measuring, applied independently to input and output counts.
export const TOLERANCE = { absoluteTokens: 2, relativePercent: 2 } as const;

export const OFFER_ID = 'qwen3-0.6b-local-v1';

// A declared offer has no public tokenizer to count its prompt before execution; its context and budget
// checks use this typical UTF-8 bytes per token. The bill itself is bounded by bytes on delivery.
export const DECLARED_ESTIMATE = {
  bytesPerToken: 4,
  denseBytesPerToken: 3,
  mostBytesPerToken: 32,
  minimumAnswer: 256,
  templateTokens: 64,
} as const;

export const RECOUNT_BYTES_PER_TOKEN = 8;

export const INPUT_RESERVE = {
  conversationTokens: 1536,
  messageTokens: 16,
  shortQuestionShare: 0.5,
  rememberedLetters: 1024,
  rememberedTexts: 2048,
  rememberedReaders: 64,
} as const;

export const LOOP_SEARCH = {
  windowLetters: 16_384,
  longestStart: 256,
  leastRepeats: 3,
} as const;

export const TEXT_TOKENS = {
  ceilingShare: 0.12,
  pieceLetters: 13,
  joinedLettersPerToken: 1.2,
  capitalLetters: 2,
  capitalTokens: 1.6,
  cyrillicCapitalTokens: 2.7,
  capitalPieceTokens: 1.1,
  capitalsPerToken: 1.1,
  splitPieceTokens: 1.25,
  joinTokens: 0.85,
  hanTokens: 1.2,
  hanJoinTokens: 2,
  kanaTokens: 1.25,
  rareLetterTokens: 2,
  arabicTokens: 1,
  hebrewTokens: 1.5,
  devanagariTokens: 1.4,
  bengaliTamilTokens: 1.65,
  indicTokens: 2.1,
  otherTokens: 1.2,
  otherDigitTokens: 2,
  composedLetters: 1024,
  stepLetters: 1024,
  weighedLetters: 262_144,
  looseShare: 0.8,
  linesTokens: 1,
  newlinesPerToken: 4,
  blanksPerToken: 16,
  loopLetters: 16,
} as const;

// Longest issued-to-expiry window a buyer accepts; the seller signs offers with exactly this lifetime.
export const OFFER_LIFETIME_MS = 4 * 60_000;

export const CHARGE_ANOMALIES = {
  OVERCHARGE: 'overcharge',
  UNDERCHARGE: 'undercharge',
  FAILED: 'failed',
  INCOMPLETE: 'incomplete',
  NONE: 'none',
} as const;

export const OBSERVED_DONE_REASONS = {
  ...ENGINE_DONE_REASONS,
  UNKNOWN: 'unknown',
} as const;
export type ChargeAnomaly =
  (typeof CHARGE_ANOMALIES)[keyof typeof CHARGE_ANOMALIES];
export type ObservedDoneReason =
  (typeof OBSERVED_DONE_REASONS)[keyof typeof OBSERVED_DONE_REASONS];

// Proposed local control admission policy; these values do not define wire framing.
export const CONTROL_CAPACITY = {
  connections: 32,
  connectionsPerPeer: 4,
  queries: 32,
  queriesPerPeer: 4,
  globalRate: 100,
  globalBurst: 100,
  peerRate: 5,
  peerBurst: 10,
  peers: 1024,
  peerIdleMs: 60000,
  queryMs: 10000,
  connectionIdleMs: 10000,
  millisecondsPerSecond: 1000,
} as const;

// Buyer seller-selection policy (GYB-DOC-029), owned by seller-selection.ts; proposed values.
export const SELLER_SELECTION_CODES = {
  INVALID: 'INVALID_SELECTION_INPUT',
  NO_CANDIDATES: 'NO_SELLER_CANDIDATES',
  // Automatic selection only: some seller offers the model at an acceptable reasoning level, but
  // above the buyer's maxAtomic or price ceilings (a zero maxAtomic admits only free listings). A
  // pinned seller that fails on price reports PINNED_REJECTED.
  PRICE_ABOVE_BUDGET: 'SELLER_PRICE_ABOVE_BUDGET',
  LEVEL_UNSUPPORTED: 'SELECTION_LEVEL_UNSUPPORTED',
  PINNED_REJECTED: 'PINNED_SELLER_REJECTED',
  // The pinned seller passes every filter except a local cooldown; the result carries its end.
  PINNED_IN_COOLDOWN: 'PINNED_SELLER_IN_COOLDOWN',
  RATE_LIMITED: 'SELLER_RATE_LIMITED',
  UNVERIFIED: 'SELLER_VERIFICATION_UNAVAILABLE',
} as const;
export type SellerSelectionCode =
  (typeof SELLER_SELECTION_CODES)[keyof typeof SELLER_SELECTION_CODES];

export const PINNED_REJECTIONS = {
  PRICE: 'price',
  MAXIMUM: 'maximum',
  MODEL: 'model',
  UNKNOWN: 'unknown',
  OFFLINE: 'offline',
} as const;
export type PinnedRejection =
  (typeof PINNED_REJECTIONS)[keyof typeof PINNED_REJECTIONS];

export const PINNED_PRICE_MARGIN_PERCENT = 5 as const;

export const PRICE_GUARD_VERDICTS = {
  SAME: 'same',
  DROP: 'drop',
  RISE: 'rise',
} as const;
export type PriceGuardVerdict =
  (typeof PRICE_GUARD_VERDICTS)[keyof typeof PRICE_GUARD_VERDICTS];

// Checkability badges (GYB-DOC-001). The v2 catalog carries none, so the caller derives them.
export const SELLER_BADGES = {
  DECLARED_USAGE: 'declared-usage',
  MEASURABLE_USAGE: 'measurable-usage',
  VERIFIED_MODEL: 'verified-model',
} as const;
export type SellerBadge = (typeof SELLER_BADGES)[keyof typeof SELLER_BADGES];
// Weakest first; a minimum badge accepts every later entry.
export const SELLER_BADGE_ORDER = [
  SELLER_BADGES.DECLARED_USAGE,
  SELLER_BADGES.MEASURABLE_USAGE,
  SELLER_BADGES.VERIFIED_MODEL,
] as const satisfies readonly SellerBadge[];

// Proposed local router policy (GYB-DOC-029); tune per release, never per request.
// A caller such as the managed gateway may inject its own values of the same shape.
export const SELLER_SELECTION_POLICY = {
  defaultCandidates: 3,
  maxCandidates: 5,
  maxSellers: 4096,
  // A free offer weighs this many times the cheapest paid survivor of its tier.
  freeWeightMultiple: 2,
  // An open payment channel makes a seller look this much cheaper (no new deposit rent).
  openChannelPriceFactor: 0.8,
  // A failing seller keeps a small chance to recover, never zero.
  reputationMin: 0.03,
  reputationMax: 2,
  // Added to the smoothed success rate; 0 lets failures scale the weight down directly.
  successFactorBase: 0,
  latencyReferenceMs: 1000,
  latencyFactorMin: 0.5,
  latencyFactorMax: 1.5,
  waitFactorBase: 0.5,
  // Wait accuracy assumed without observations: neutral, not perfect.
  neutralWaitAccuracy: 0.5,
  // Pseudo-samples that shrink latency and wait factors toward neutral while history is short.
  historyPriorSamples: 5,
  // A previous seller keeps the first slot while its weight is at least this fraction of the best.
  stickyWeightFraction: 0.8,
} as const;
export type SellerSelectionPolicy = {
  readonly [Key in keyof typeof SELLER_SELECTION_POLICY]: number;
};

// Bounded free execution state for one stable configured offer.
export const FREE_EXECUTION_ADMISSION = {
  utcDayMs: 86_400_000,
  maxReplayEntries: 4096,
  maxBuyers: 1024,
  maxConcurrent: 1,
} as const;

// Read-only identity observations and trust decisions; signatures and RPC reads belong to adapters.
export const IDENTITY_LOOKUP_KINDS = {
  BOUND: 'bound',
  MISSING: 'missing',
  UNAVAILABLE: 'unavailable',
} as const;
export const IDENTITY_LOOKUP_FAILURES = {
  INVALID: 'invalid',
  UNAVAILABLE: 'unavailable',
  AMBIGUOUS: 'ambiguous',
  LIMIT: 'limit',
  TIMEOUT: 'timeout',
  CANCELLED: 'cancelled',
  NETWORK: 'network',
} as const;
export type IdentityLookupFailure =
  (typeof IDENTITY_LOOKUP_FAILURES)[keyof typeof IDENTITY_LOOKUP_FAILURES];
export const IDENTITY_TRUST_SOURCES = {
  REGISTRY: 'registry',
  MANUAL: 'manual',
} as const;
export type IdentityTrustSource =
  (typeof IDENTITY_TRUST_SOURCES)[keyof typeof IDENTITY_TRUST_SOURCES];
export const IDENTITY_POLICY_CODES = {
  INVALID: 'IDENTITY_POLICY_INVALID',
  SCOPE: 'IDENTITY_POLICY_SCOPE_MISMATCH',
  NOT_FOUND: 'IDENTITY_POLICY_NOT_FOUND',
  UNAVAILABLE: 'IDENTITY_POLICY_UNAVAILABLE',
  AMBIGUOUS: 'IDENTITY_POLICY_AMBIGUOUS',
  LIMIT: 'IDENTITY_POLICY_LIMIT',
  TIMEOUT: 'IDENTITY_POLICY_TIMEOUT',
  CANCELLED: 'IDENTITY_POLICY_CANCELLED',
  NETWORK: 'IDENTITY_POLICY_NETWORK_MISMATCH',
  OWNER_MISMATCH: 'IDENTITY_POLICY_OWNER_MISMATCH',
  OWNER_CHANGED: 'IDENTITY_POLICY_OWNER_CHANGED',
  STALE: 'IDENTITY_POLICY_STALE_BINDING',
  CONFLICT: 'IDENTITY_POLICY_BINDING_CONFLICT',
  REVOKED: 'IDENTITY_POLICY_REVOKED',
} as const;
export type IdentityPolicyCode =
  (typeof IDENTITY_POLICY_CODES)[keyof typeof IDENTITY_POLICY_CODES];
export const IDENTITY_POLICY_LIMITS = {
  maxSequence: 0xffff_ffff_ffff_ffffn,
} as const;

// First private free-receipt policy: per-instance active work, no queue or external collection.
export const RECEIPT_COLLECTOR_LIMITS = {
  bytes: 4096,
  depth: 16,
  active: 4,
} as const;
export const RECEIPT_COLLECTOR_CODES = {
  INVALID: 'COLLECTOR_INVALID',
  LIMIT: 'COLLECTOR_LIMIT',
  SIGNATURE: 'COLLECTOR_SIGNATURE',
  BINDING: 'COLLECTOR_BINDING',
  NOT_FREE: 'COLLECTOR_NOT_FREE',
  PAIR_REQUIRED: 'COLLECTOR_PAIR_REQUIRED',
  DISPUTE: 'COLLECTOR_DISPUTE',
  CONFLICT: 'COLLECTOR_CONFLICT',
  BUSY: 'COLLECTOR_BUSY',
  CANCELLED: 'COLLECTOR_CANCELLED',
  STORAGE: 'COLLECTOR_STORAGE',
} as const;
export type ReceiptCollectorCode =
  (typeof RECEIPT_COLLECTOR_CODES)[keyof typeof RECEIPT_COLLECTOR_CODES];
export const RECEIPT_COLLECTOR_WRITES = {
  INSERTED: 'inserted',
  IDENTICAL: 'identical',
  CONFLICT: 'conflict',
  FULL: 'full',
} as const;
export type ReceiptCollectorWrite =
  (typeof RECEIPT_COLLECTOR_WRITES)[keyof typeof RECEIPT_COLLECTOR_WRITES];
export const RECEIPT_COLLECTOR_STATUSES = {
  STORED: 'stored',
  DUPLICATE: 'duplicate',
} as const;
export type ReceiptCollectorStatus =
  (typeof RECEIPT_COLLECTOR_STATUSES)[keyof typeof RECEIPT_COLLECTOR_STATUSES];

// Public collector policy over verified receipts from either party. Internal states, not wire values.
// DISPUTED mirrors the buyer's signed verdict; the status is a collector state, not that wire value.
export const PUBLIC_RECEIPT_STATUSES = {
  BILATERAL: 'bilateral',
  DISPUTED: 'disputed',
  SELLER_ONLY: 'seller-only',
} as const;
export type PublicReceiptStatus =
  (typeof PUBLIC_RECEIPT_STATUSES)[keyof typeof PUBLIC_RECEIPT_STATUSES];
// How a newly reported receipt combines with the one already stored under its key.
export const PUBLIC_RECEIPT_MERGES = {
  INSERT: 'insert',
  IDENTICAL: 'identical',
  // The stored seller-only receipt gains its first buyer half.
  UPGRADE: 'upgrade',
  // A different signed seller record under the same key: evidence against the seller. The stored
  // receipt (and any buyer dispute it carries) stays and still counts.
  SELLER_CONFLICT: 'seller-conflict',
  // A second, different buyer attestation: evidence against the buyer. The first one stays.
  BUYER_CONFLICT: 'buyer-conflict',
} as const;
export type PublicReceiptMerge =
  (typeof PUBLIC_RECEIPT_MERGES)[keyof typeof PUBLIC_RECEIPT_MERGES];

// Hex radix for receipt fingerprints and digests computed by collection policy, not a wire/signing domain.
export const RECEIPT_COLLECTOR_FINGERPRINT_RADIX = 16;

// Pilot ceiling in atomic units of six-decimal USDC; applies to one channel deposit.
export const MAINNET_PILOT_MAX_USDC_ATOMIC = '1000000';

// Buyer-local routing choices; these are not protocol wire values.
export const BUYER_BUSY_POLICIES = {
  WAIT: 'wait',
  REROUTE: 'reroute',
  REJECT: 'reject',
} as const;
export type BuyerBusyPolicy =
  (typeof BUYER_BUSY_POLICIES)[keyof typeof BUYER_BUSY_POLICIES];
export const BUYER_ROUTING_CODES = {
  INVALID: 'BUYER_ROUTING_INVALID',
  BUSY: 'BUYER_ROUTING_BUSY',
  QUEUE_TIMEOUT: 'BUYER_ROUTING_QUEUE_TIMEOUT',
} as const;
export type BuyerRoutingCode =
  (typeof BUYER_ROUTING_CODES)[keyof typeof BUYER_ROUTING_CODES];

export const CHANNEL_ACTIONS = {
  HOLD: 'hold',
  PROBE: 'probe-opening',
  RELEASE: 'release-unsent',
  CREDIT: 'credit-settlement',
  OBSERVE: 'observe-settlement',
  RECOVER: 'recover-expired',
} as const;

export type ChannelAction =
  (typeof CHANNEL_ACTIONS)[keyof typeof CHANNEL_ACTIONS];
