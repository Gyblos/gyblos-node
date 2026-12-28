// Catalogs for reusable payment sessions; existing execution and payment contracts stay independent.
export const MERCHANT_DOMAINS = {
  batch: 'gyblos/merchant-batch/v1\n',
  line: 'gyblos/merchant-line/v1\n',
} as const;
export const SESSION_CODES = {
  OPENING_ABSENT: 'PAYMENT_SESSION_OPENING_ABSENT',
  OPENING_RETURNED: 'PAYMENT_SESSION_OPENING_RETURNED',
  OPENING_PENDING: 'PAYMENT_SESSION_OPENING_PENDING',
  REQUEST_DECLINED: 'PAYMENT_SESSION_REQUEST_DECLINED',
  INVALID: 'PAYMENT_SESSION_INVALID',
  BINDING: 'PAYMENT_SESSION_BINDING',
  PRICE_CHANGED: 'PAYMENT_SESSION_PRICE_CHANGED',
  BUSY: 'PAYMENT_SESSION_BUSY',
  CLOSED: 'PAYMENT_SESSION_CLOSED',
  EXPIRED: 'PAYMENT_SESSION_EXPIRED',
  REPLACEMENT_REQUIRED: 'PAYMENT_SESSION_REPLACEMENT_REQUIRED',
  STATUS_UNKNOWN: 'PAYMENT_SESSION_STATUS_UNKNOWN',
  LIMIT: 'PAYMENT_SESSION_LIMIT',
  UNVERIFIED: 'PAYMENT_SESSION_UNVERIFIED',
  UNAVAILABLE: 'PAYMENT_SESSION_UNAVAILABLE',
  FEE_PAYER_RENT: 'PAYMENT_SESSION_FEE_PAYER_RENT',
} as const;
export type SessionCode = (typeof SESSION_CODES)[keyof typeof SESSION_CODES];
export const OPENING_STATUS = {
  PRESENT: 'present',
  ABSENT: 'absent',
  FEE_PAYER_RENT: 'fee-payer-rent',
  UNKNOWN: 'unknown',
} as const;
export type OpeningStatus =
  (typeof OPENING_STATUS)[keyof typeof OPENING_STATUS];
export const SESSION_STATES = {
  OPENING: 'opening',
  OPEN: 'open',
  CLOSING: 'closing',
  CLOSED: 'closed',
} as const;
export type SessionState = (typeof SESSION_STATES)[keyof typeof SESSION_STATES];
export const PAYMENT_SESSION = {
  version: 1,
  requestIdBytes: 16,
  digestBytes: 32,
  domain: 'gyblos/payment-session/v1\n',
  voucherExpiry: 0,
} as const;

export const SESSION_REFUND_TEXT = {
  NOT_SHOWN: 'Closed: the network no longer shows if your refund came back.',
  LOST: 'Not returned: your USDC account was closed when the channel ended.',
} as const;
