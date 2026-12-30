import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import {
  stoppedSellerMessage,
  UNVERIFIED_SELLER_MESSAGE,
} from '@gyblos/node/buyer-channel-message';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API, isChannelBlocker } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/payments/constants';

import { MONEY_COPY } from './money-copy';

const REASON = {
  DEPOSIT_ABSENT: 'never-sent-deposit-absent',
  DEPOSIT_PENDING: 'never-sent-deposit-pending',
  FEE_PAYER_RENT: 'never-sent-fee-payer-rent',
  SELLER_UNAVAILABLE: 'never-sent-seller-unavailable',
  SELLER_UNVERIFIED: 'never-sent-seller-unverified',
  NOT_PREPARED: 'never-sent-payment-not-prepared',
  SELLER_PRICE: 'never-sent-seller-price',
  BUSY: 'never-sent-busy',
  TIMED_OUT: 'never-sent-timed-out',
  REQUEST_REFUSED: 'never-sent-request-refused',
  SINGLE_MESSAGE: 'never-sent-single-message',
  LIMIT: 'never-sent-limit',
  REQUEST_TOO_LARGE: 'never-sent-request-too-large',
  KEY_LIMIT: 'never-sent-key-limit',
  KEY_REFUSED: 'never-sent-key-refused',
  PAYMENT_REVIEW: 'never-sent-payment-review',
  PAYER_LOCKED: 'never-sent-payer-locked',
  PAYMENT_REFUSED: 'never-sent-payment-refused',
  LOCAL_BUYER: 'never-sent-local-buyer',
  CANCELLED: 'never-sent-cancelled',
  FREE_ALLOWANCE: 'never-sent-free-allowance',
  SELLER_PAUSED: 'never-sent-seller-paused',
  CHOOSE_AGAIN: 'never-sent-choose-again',
  MODEL_UNAVAILABLE: 'never-sent-model-unavailable',
  PAYMENT_CHECKING: 'never-sent-payment-checking',
  PAID_OFF: 'never-sent-paid-off',
  RESTART_APP: 'never-sent-restart-app',
} as const;
type FixedReason = (typeof REASON)[keyof typeof REASON];
const STOPPED_SELLER = 'never-sent-seller-stopped-';
type StoppedReason = `${typeof STOPPED_SELLER}${number}`;
export type NeverSentReason = FixedReason | StoppedReason;

export const NEVER_SENT_REASON = { NOT_SENT: 'not-sent', ...REASON } as const;

export const NOT_SENT_REFERENCE = 'BUYER_NOT_SENT_UNMAPPED';
const GENERIC_NOT_SENT = 'The buyer stopped this question before sending it.';
export const NOT_SENT_TEXT = `${GENERIC_NOT_SENT} Report code ${NOT_SENT_REFERENCE} if this repeats.`;

const COPY: Record<FixedReason, string> = {
  [REASON.DEPOSIT_ABSENT]:
    'The channel deposit did not go through, so no funds moved. Your message was not sent.',
  [REASON.DEPOSIT_PENDING]:
    'The network has not confirmed the channel deposit yet. Your message was not sent. Wait a moment, then check status before sending again.',
  [REASON.FEE_PAYER_RENT]:
    'This seller does not have enough SOL to open a payment channel. This is not a problem with your wallet, and no funds moved. Choose another seller.',
  [REASON.SELLER_UNAVAILABLE]:
    'This seller or model is not available for this request right now. Your message was not sent. Choose another seller or model.',
  [REASON.SELLER_UNVERIFIED]: UNVERIFIED_SELLER_MESSAGE,
  [REASON.NOT_PREPARED]: MONEY_COPY.notPrepared,
  [REASON.SELLER_PRICE]:
    'No seller fits your price limits right now. Your message was not sent. Choose another model or review your budget.',
  [REASON.BUSY]:
    'The seller or this buyer is busy with another request. Your message was not sent. Wait a moment, then send it again.',
  [REASON.TIMED_OUT]:
    'The request timed out before it was sent. Your message was not sent. Send it again.',
  [REASON.REQUEST_REFUSED]:
    'The request was refused before anything was charged. Your message was not sent. Edit the question and send it again.',
  [REASON.SINGLE_MESSAGE]:
    'Paid sellers accept one user message per request. Your message was not sent. Edit the question or choose another seller.',
  [REASON.LIMIT]:
    'The channel or spending limit cannot cover this message. Your message was not sent. Review the per-request maximum and channel deposit limits in the buyer profile.',
  [REASON.REQUEST_TOO_LARGE]:
    'This message is too long for the seller. Your message was not sent. Shorten it or choose another model.',
  [REASON.KEY_LIMIT]:
    'The API key spend limit cannot cover this request. Your message was not sent. Review the key in API keys.',
  [REASON.KEY_REFUSED]:
    'The API key cannot send this request. Your message was not sent. Check the key in API keys.',
  [REASON.PAYMENT_REVIEW]:
    'An earlier payment needs review first. Your message was not sent. Review it in Billing.',
  [REASON.PAYER_LOCKED]:
    'To pay, unlock your wallet in Billing, Details, and keep the wallet the local buyer pays from active. If it still fails, restart the app. Your message was not sent.',
  [REASON.PAYMENT_REFUSED]:
    'The payment could not be authorized, so your message was not sent. Check payment status in Billing before sending again.',
  [REASON.LOCAL_BUYER]:
    'The local buyer could not complete this request, so nothing was sent. Restart the app, then send again.',
  [REASON.CANCELLED]:
    'The request was stopped before it was sent. Your message was not sent.',
  [REASON.FREE_ALLOWANCE]:
    'The seller has reached its free allowance. Your message was not sent. Try another model or come back later.',
  [REASON.SELLER_PAUSED]:
    'This seller is not taking your questions right now. Your message was not sent. It will take them again within an hour. Until then, choose another seller.',
  [REASON.CHOOSE_AGAIN]: MONEY_COPY.chooseAgain,
  [REASON.MODEL_UNAVAILABLE]: MONEY_COPY.modelUnavailable,
  [REASON.PAYMENT_CHECKING]: MONEY_COPY.paymentChecking,
  [REASON.PAID_OFF]: MONEY_COPY.paidOff,
  [REASON.RESTART_APP]: MONEY_COPY.restartApp,
};

type CatalogCode =
  | (typeof SESSION_CODES)[keyof typeof SESSION_CODES]
  | (typeof BUYER_ROUTING_CODES)[keyof typeof BUYER_ROUTING_CODES]
  | (typeof SELLER_SELECTION_CODES)[keyof typeof SELLER_SELECTION_CODES]
  | (typeof PAID_BUYER_CODES)[keyof typeof PAID_BUYER_CODES]
  | (typeof PAID_EXECUTION_CODES)[keyof typeof PAID_EXECUTION_CODES]
  | (typeof FREE_EXECUTION_CODES)[keyof typeof FREE_EXECUTION_CODES]
  | (typeof BUYER_KEY_CODES)[keyof typeof BUYER_KEY_CODES]
  | (typeof PAYMENT_ERROR_CODES)[keyof typeof PAYMENT_ERROR_CODES]
  | typeof BUYER_API.CONTEXT_LENGTH_EXCEEDED
  | typeof BUYER_API.MODEL_NOT_FOUND
  | typeof BUYER_API.NO_OFFER;

const REASON_ENTRIES: readonly (readonly [CatalogCode, NeverSentReason])[] = [
  [SESSION_CODES.OPENING_ABSENT, REASON.DEPOSIT_ABSENT],
  [SESSION_CODES.OPENING_PENDING, REASON.DEPOSIT_PENDING],
  [SESSION_CODES.FEE_PAYER_RENT, REASON.FEE_PAYER_RENT],
  [SESSION_CODES.UNVERIFIED, REASON.SELLER_UNAVAILABLE],
  [SESSION_CODES.UNAVAILABLE, REASON.NOT_PREPARED],
  [SESSION_CODES.LIMIT, REASON.LIMIT],
  [SESSION_CODES.INVALID, REASON.REQUEST_REFUSED],
  [SESSION_CODES.BUSY, REASON.BUSY],
  [BUYER_ROUTING_CODES.BUSY, REASON.BUSY],
  [BUYER_ROUTING_CODES.QUEUE_TIMEOUT, REASON.TIMED_OUT],
  [BUYER_ROUTING_CODES.INVALID, REASON.REQUEST_REFUSED],
  [SELLER_SELECTION_CODES.INVALID, REASON.REQUEST_REFUSED],
  [SELLER_SELECTION_CODES.NO_CANDIDATES, REASON.SELLER_UNAVAILABLE],
  [SELLER_SELECTION_CODES.UNVERIFIED, REASON.SELLER_UNVERIFIED],
  [SELLER_SELECTION_CODES.PRICE_ABOVE_BUDGET, REASON.SELLER_PRICE],
  [SELLER_SELECTION_CODES.LEVEL_UNSUPPORTED, REASON.SELLER_UNAVAILABLE],
  [SELLER_SELECTION_CODES.PINNED_REJECTED, REASON.SELLER_UNAVAILABLE],
  [SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN, REASON.SELLER_UNAVAILABLE],
  [SELLER_SELECTION_CODES.RATE_LIMITED, REASON.SELLER_UNAVAILABLE],
  [PAID_BUYER_CODES.UNRESOLVED, REASON.PAYMENT_REVIEW],
  [PAID_BUYER_CODES.UNAVAILABLE, REASON.SELLER_UNAVAILABLE],
  [PAID_BUYER_CODES.UNSUPPORTED, REASON.SINGLE_MESSAGE],
  [PAID_BUYER_CODES.BUSY, REASON.BUSY],
  [PAID_BUYER_CODES.BALANCE_FREEING, REASON.BUSY],
  [PAID_BUYER_CODES.SELLER_PAUSED, REASON.SELLER_PAUSED],
  [PAID_BUYER_CODES.SELLER_STOPPED, REASON.SELLER_UNAVAILABLE],
  [PAID_BUYER_CODES.UNAUTHORIZED, REASON.LOCAL_BUYER],
  [PAID_BUYER_CODES.PAYER_LOCKED, REASON.PAYER_LOCKED],
  [PAID_EXECUTION_CODES.INVALID, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.VERSION, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.LIMIT, REASON.LIMIT],
  [PAID_EXECUTION_CODES.BINDING, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.SIGNATURE, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.REPLAY, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.NOT_PAID, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.UNSUPPORTED, REASON.REQUEST_REFUSED],
  [PAID_EXECUTION_CODES.BUSY, REASON.BUSY],
  [PAID_EXECUTION_CODES.ENGINE, REASON.SELLER_UNAVAILABLE],
  [PAID_EXECUTION_CODES.TIMEOUT, REASON.TIMED_OUT],
  [PAID_EXECUTION_CODES.CANCELLED, REASON.CANCELLED],
  [PAID_EXECUTION_CODES.INTERNAL, REASON.SELLER_UNAVAILABLE],
  [PAID_EXECUTION_CODES.SELLER_CANNOT_CONTINUE, REASON.SELLER_UNAVAILABLE],
  [PAID_EXECUTION_CODES.PAYMENT_MISMATCH, REASON.PAYMENT_REFUSED],
  [PAID_EXECUTION_CODES.PAYMENT_REJECTED, REASON.PAYMENT_REFUSED],
  [PAID_EXECUTION_CODES.PAYMENT_UNAVAILABLE, REASON.PAYMENT_REFUSED],
  [PAID_EXECUTION_CODES.BUDGET_EXHAUSTED, REASON.LIMIT],
  [FREE_EXECUTION_CODES.INVALID, REASON.REQUEST_REFUSED],
  [FREE_EXECUTION_CODES.VERSION, REASON.REQUEST_REFUSED],
  [FREE_EXECUTION_CODES.BINDING, REASON.REQUEST_REFUSED],
  [FREE_EXECUTION_CODES.SIGNATURE, REASON.REQUEST_REFUSED],
  [FREE_EXECUTION_CODES.REPLAY, REASON.REQUEST_REFUSED],
  [FREE_EXECUTION_CODES.NOT_FREE, REASON.REQUEST_REFUSED],
  [FREE_EXECUTION_CODES.LIMIT, REASON.REQUEST_TOO_LARGE],
  [FREE_EXECUTION_CODES.EXPIRED, REASON.SELLER_UNAVAILABLE],
  [FREE_EXECUTION_CODES.PEER, REASON.SELLER_UNAVAILABLE],
  [FREE_EXECUTION_CODES.DAILY_CAP, REASON.FREE_ALLOWANCE],
  [FREE_EXECUTION_CODES.BUYER_CAP, REASON.FREE_ALLOWANCE],
  [FREE_EXECUTION_CODES.UNSUPPORTED, REASON.SELLER_UNAVAILABLE],
  [FREE_EXECUTION_CODES.BUSY, REASON.BUSY],
  [FREE_EXECUTION_CODES.ENGINE, REASON.SELLER_UNAVAILABLE],
  [FREE_EXECUTION_CODES.TIMEOUT, REASON.TIMED_OUT],
  [FREE_EXECUTION_CODES.CANCELLED, REASON.CANCELLED],
  [FREE_EXECUTION_CODES.INTERNAL, REASON.SELLER_UNAVAILABLE],
  [FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE, REASON.SELLER_UNAVAILABLE],
  [BUYER_KEY_CODES.INVALID, REASON.REQUEST_REFUSED],
  [BUYER_KEY_CODES.UNAUTHORIZED, REASON.KEY_REFUSED],
  [BUYER_KEY_CODES.REVOKED, REASON.KEY_REFUSED],
  [BUYER_KEY_CODES.LIMIT, REASON.KEY_LIMIT],
  [BUYER_KEY_CODES.CAPACITY, REASON.KEY_REFUSED],
  [PAYMENT_ERROR_CODES.UNTRUSTED_TERMS, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.ALREADY_AUTHORIZED, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.JOURNAL_UNAVAILABLE, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.AUTHORIZATION_MISMATCH, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.CHANNEL_REUSED, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.INVALID_CHARGE, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.TERMS_EXPIRED, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.ALREADY_SETTLED, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.RECEIPT_MISMATCH, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.UNAVAILABLE, REASON.PAYMENT_REFUSED],
  [PAYMENT_ERROR_CODES.SETTLEMENT_LAPSED, REASON.PAYMENT_REFUSED],
  [BUYER_API.CONTEXT_LENGTH_EXCEEDED, REASON.REQUEST_TOO_LARGE],
  [BUYER_API.MODEL_NOT_FOUND, REASON.SELLER_UNAVAILABLE],
  [BUYER_API.NO_OFFER, REASON.SELLER_UNAVAILABLE],
];
const REASON_BY_CODE = new Map<string, NeverSentReason>(REASON_ENTRIES);
const REASONS: ReadonlySet<string> = new Set(Object.values(REASON));
const STOPPED_MINUTES = new RegExp(`^${STOPPED_SELLER}([1-9][0-9]?)$`, 'u');
const SAYS_ONLY_NOT_SENT: ReadonlySet<NeverSentReason> = new Set([
  REASON.SELLER_UNAVAILABLE,
  REASON.NOT_PREPARED,
  REASON.SELLER_PRICE,
  REASON.BUSY,
  REASON.TIMED_OUT,
  REASON.REQUEST_REFUSED,
  REASON.SINGLE_MESSAGE,
  REASON.REQUEST_TOO_LARGE,
  REASON.KEY_LIMIT,
  REASON.KEY_REFUSED,
  REASON.PAYMENT_REVIEW,
  REASON.PAYER_LOCKED,
  REASON.LOCAL_BUYER,
  REASON.CANCELLED,
  REASON.FREE_ALLOWANCE,
  REASON.SELLER_PAUSED,
]);

const stoppedMinutes = (value: unknown) =>
  typeof value === 'string' ? STOPPED_MINUTES.exec(value)?.[1] : undefined;
export const stoppedSellerReason = (minutes: number): StoppedReason =>
  `${STOPPED_SELLER}${minutes}`;
const isFixedReason = (value: unknown): value is FixedReason =>
  typeof value === 'string' && REASONS.has(value);

export function isNeverSentReason(value: unknown): value is NeverSentReason {
  return isFixedReason(value) || stoppedMinutes(value) !== undefined;
}

export function neverSentReasonOf(code: unknown): NeverSentReason | undefined {
  return typeof code === 'string' ? REASON_BY_CODE.get(code) : undefined;
}

export function provenReasonOf(
  code: unknown,
  uncharged: boolean,
): NeverSentReason | undefined {
  if (!uncharged && isChannelBlocker(code)) return REASON.SELLER_UNAVAILABLE;
  const reason = neverSentReasonOf(code);
  return !reason || uncharged || SAYS_ONLY_NOT_SENT.has(reason)
    ? reason
    : REASON.SELLER_UNAVAILABLE;
}

export function neverSentCopy(reason: unknown): string | undefined {
  if (isFixedReason(reason)) return COPY[reason];
  const minutes = stoppedMinutes(reason);
  return minutes && stoppedSellerMessage(Number(minutes));
}

export function neverSentText(reason: NeverSentReason) {
  return neverSentCopy(reason) ?? NOT_SENT_TEXT;
}

export function isNotSentReason(
  reason: unknown,
): reason is (typeof NEVER_SENT_REASON)[keyof typeof NEVER_SENT_REASON] {
  return reason === NEVER_SENT_REASON.NOT_SENT || isNeverSentReason(reason);
}

export function isSellerRefusal(reason: unknown) {
  return reason === REASON.FEE_PAYER_RENT;
}
