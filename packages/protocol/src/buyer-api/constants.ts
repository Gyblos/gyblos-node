// Public local-buyer API names; these do not change the signed inference protocol.
export const BUYER_API = {
  CHANNEL_ELIGIBILITY_PATH: '/v1/gyblos/channel-eligibility',
  STATUS_PATH: '/v1/gyblos/status',
  RECONCILE_POOL_HEADER: 'gyblos-pool-reconciliation',
  RECONCILE_POOL_PATH: '/v1/gyblos/reconcile-pool',
  PAID_PREPARATION_PATH: '/v1/gyblos/prepare-paid-chat',
  PAID_PREPARATION_HEADER: 'gyblos-paid-preparation',
  CANCEL_QUEUED_PATH: '/v1/gyblos/cancel-queued',
  CANCEL_QUEUED_HEADER: 'gyblos-queued-cancellation',
  QUEUE_ID_HEADER: 'gyblos-queue-id',
  CHANNEL_CHAT_PATH: '/v1/gyblos/channel-chat',
  AUTO: 'auto',
  EXPLICIT_FREE_HEADER: 'gyblos-explicit-free',
  AUTO_FIELD: 'gyblos_auto',
  FREE_ONLY_FIELD: 'gyblos_free_only',
  OPENING_INTENT_FIELD: 'gyblos_opening_intent',
  SELLER_CHOICE_FIELD: 'gyblos_seller_choice',
  CHAT_PATH: '/v1/gyblos/chat',
  PAYMENT_FIELD: 'gyblos_payment',
  EXECUTION_FIELD: 'gyblos_execution',
  ERROR_CODE_FIELD: 'gyblos_code',
  CONTEXT_LENGTH_EXCEEDED: 'context_length_exceeded',
  NEVER_SENT_FIELD: 'gyblos_never_sent',
  VERSION: 1,
  POLICY_CHANGED_STATUS: 412,
  POLICY_CHANGED_CODE: 'BUYER_POLICY_CHANGED',
  TOKENIZER_UNAVAILABLE: 'BUYER_TOKENIZER_UNAVAILABLE',
  MAX_ATOMIC_DIGITS: 20,
  MAX_MODEL_LENGTH: 128,
  POLICY_PATTERN:
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  ADDRESS_PATTERN: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
} as const;
export const BUYER_SIDECAR = {
  SET_RENEWAL: 'set-renewal',
  SET_PAYER: 'set-payer',
  SET_PROMO: 'set-promo',
  PROMO_STATUS: 'promo-status',
  PAYER: 'buyer-payer',
  STOP_IF_IDLE: 'stop-if-idle',
  IDLE: 'buyer-idle',
  BUSY: 'buyer-busy',
  READY: 'buyer-ready',
  ERROR: 'buyer-error',
  DEPOSIT_MINIMUM: 'BUYER_SESSION_DEPOSIT_BELOW_MINIMUM',
  SESSION_REQUIRED: 'PAID_SELECTION_REQUIRES_SESSION',
  STOP: 'buyer-stop',
  RECOVER: 'recover',
  RECOVERED: 'buyer-recovered',
  NETWORK_ENVIRONMENT: 'GYBLOS_BUYER_NETWORK',
} as const;
export const BUYER_SIDECAR_EXIT = {
  PROMO_NOT_INITIALIZED: 2,
} as const;

export const PORTAL_SIDECAR = {
  READY: 'gateway-ready',
  STOP: 'gateway-stop',
  ERROR: 'gateway-error',
  MAX_URL: 128,
  MAX_MESSAGE: 256,
  MAX_PORT: 65_535,
} as const;

export const PORTAL_TUNNEL_SIDECAR = {
  MODE: 'gateway-tunnel',
  CONNECTOR_MODE: 'gateway-tunnel-connector',
  READY_STATE: 'gateway-tunnel-ready-state',
  TOKEN_ENVIRONMENT: 'GYBLOS_CLOUDFLARE_TUNNEL_TOKEN',
  MAX_TOKEN: 8192,
  TOKEN_PATTERN: /^[A-Za-z0-9+/_=-]+$/,
  ACQUISITION_ERROR: 'TUNNEL_ACQUISITION_FAILED',
} as const;

export function isBuyerSessionConfigFailure(
  kind: unknown,
): kind is
  typeof BUYER_SIDECAR.SESSION_REQUIRED | typeof BUYER_SIDECAR.DEPOSIT_MINIMUM {
  return (
    kind === BUYER_SIDECAR.SESSION_REQUIRED ||
    kind === BUYER_SIDECAR.DEPOSIT_MINIMUM
  );
}

// Delegated credentials are distinct from the buyer's private operator credential.
export const BUYER_API_KEYS = {
  VERSION: 1,
  LEDGER_VERSION: 2,
  PATH: '/v1/gyblos/api-keys',
  TOKEN_PREFIX: 'gyb_',
  TOKEN_BYTES: 32,
  TOKEN_PATTERN: /^gyb_[A-Za-z0-9_-]{43}$/,
  DIGEST_PATTERN: /^[0-9a-f]{64}$/,
  DIGEST_PREFIX_CHARS: 12,
  MAX_KEYS: 32,
  MAX_NAME: 64,
  MAX_REQUEST_BYTES: 4096,
  MAX_RESPONSE_BYTES: 65536,
  MAX_BINDING: 128,
  MAX_RETIRED_ATOMIC_DIGITS: 128,
} as const;
export const BUYER_KEY_ACTION = { CREATE: 'create', REVOKE: 'revoke' } as const;
export const BUYER_KEY_CHARGE = {
  SETTLED: 'settled',
  APPROVED: 'approved',
} as const;
export type BuyerKeyCharge =
  (typeof BUYER_KEY_CHARGE)[keyof typeof BUYER_KEY_CHARGE];
export const BUYER_KEY_SELF = { PATH: '/v1/key' } as const;
export const BUYER_KEY_CODES = {
  INVALID: 'BUYER_KEY_INVALID',
  UNAUTHORIZED: 'BUYER_KEY_UNAUTHORIZED',
  REVOKED: 'BUYER_KEY_REVOKED',
  EXPIRED: 'BUYER_KEY_EXPIRED',
  LIMIT: 'BUYER_KEY_LIMIT_REACHED',
  REVIEW: 'BUYER_KEY_NEEDS_REVIEW',
  CAPACITY: 'BUYER_KEY_CAPACITY',
} as const;
export type BuyerKeyCode =
  (typeof BUYER_KEY_CODES)[keyof typeof BUYER_KEY_CODES];
