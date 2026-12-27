import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
  type SellerSelectionCode,
} from '@gyblos/core/constants';
import {
  channelBlockerMessage,
  minutesUntil,
} from '@gyblos/node/buyer-channel-message';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
// Static desktop explanations for validated buyer failures; remote text is never displayed.
// Presentation does not change retry decisions, budget reservations or payment uncertainty.
import {
  BUYER_API,
  BUYER_SIDECAR,
  isChannelBlocker,
  type BuyerApiPolicy,
  type ChannelBlocker,
} from '@gyblos/protocol/buyer-api';
import {
  FREE_EXECUTION_CODES,
  FREE_EXECUTION_STOP_REASONS,
  type FreeExecutionCode,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { CHAT_FAILURE, type UnchargedFailure } from './constants';
import { MONEY_COPY } from './money-copy';
import {
  isNeverSentReason,
  NEVER_SENT_REASON,
  neverSentText,
  NOT_SENT_TEXT,
  provenReasonOf,
  stoppedSellerReason,
  type NeverSentReason,
} from './never-sent';

export class BuyerSessionRequired extends Error {
  constructor(
    reason:
      | typeof BUYER_SIDECAR.SESSION_REQUIRED
      | typeof BUYER_SIDECAR.DEPOSIT_MINIMUM = BUYER_SIDECAR.SESSION_REQUIRED,
  ) {
    super(
      reason === BUYER_SIDECAR.DEPOSIT_MINIMUM
        ? 'Select a paid seller and confirm its channel deposit to update the local buyer.'
        : 'Select a paid seller and set a maximum per response to enable its channel.',
    );
  }
}

type BuyerCode =
  | typeof CHAT_FAILURE.NOT_SENT
  | ChannelBlocker
  | typeof BUYER_API.TOKENIZER_UNAVAILABLE
  | typeof BUYER_ROUTING_CODES.BUSY
  | typeof PAID_EXECUTION_CODES.EXPIRED
  | typeof PAID_EXECUTION_CODES.PEER
  | FreeExecutionCode
  | SellerSelectionCode
  | UnchargedFailure
  | typeof SESSION_CODES.OPENING_ABSENT
  | typeof SESSION_CODES.OPENING_RETURNED
  | typeof SESSION_CODES.BINDING
  | typeof SESSION_CODES.UNVERIFIED
  | typeof SESSION_CODES.LIMIT
  | typeof PAID_BUYER_CODES.PAYER_LOCKED
  | typeof PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE;
export class DesktopBuyerFailure extends Error {
  constructor(
    readonly code: BuyerCode,
    message: string,
    readonly neverSent = false,
    readonly reason?: NeverSentReason,
  ) {
    super(message);
    this.name = 'DesktopBuyerFailure';
  }
}
export class CreditTurnFailure extends Error {
  constructor(override readonly cause: unknown) {
    super('Answer covered by the welcome credit did not complete');
  }
}
const BLOCKERS_WITHOUT_CLAIM: readonly ChannelBlocker[] = [
  CHAT_FAILURE.KEY_REVIEW,
  SESSION_CODES.STATUS_UNKNOWN,
  SESSION_CODES.BINDING,
  SESSION_CODES.PRICE_CHANGED,
];
const CODES_WITHOUT_CLAIM = [
  CHAT_FAILURE.KEY_REVIEW,
  BUYER_ROUTING_CODES.BUSY,
  SESSION_CODES.BINDING,
  SESSION_CODES.UNVERIFIED,
  ...Object.values(FREE_EXECUTION_CODES),
  ...Object.values(SELLER_SELECTION_CODES),
] as const;
const UNCHARGED_CODES = [
  SESSION_CODES.REQUEST_DECLINED,
  SESSION_CODES.OPENING_ABSENT,
  SESSION_CODES.OPENING_RETURNED,
  SESSION_CODES.LIMIT,
] as const;
function provenCode(
  reported: unknown,
  uncharged: boolean,
  neverSent: boolean,
): BuyerCode | undefined {
  return [
    ...CODES_WITHOUT_CLAIM,
    ...(uncharged ? UNCHARGED_CODES : []),
    ...(neverSent ? [SESSION_CODES.REQUEST_DECLINED] : []),
  ].find((code) => code === reported);
}
function explanation(code: BuyerCode, reason: unknown, free: boolean) {
  if (code === CHAT_FAILURE.KEY_REVIEW)
    return 'An API key reservation needs review. Desktop and connected tools are paused until its spending status is confirmed.';
  if (code === BUYER_ROUTING_CODES.BUSY)
    return 'The selected seller or channel is busy.';
  if (code === SESSION_CODES.REQUEST_DECLINED)
    return 'The seller declined this request before charging you. You can send another message using this channel.';
  if (code === SESSION_CODES.OPENING_RETURNED)
    return 'The unused channel deposit was returned. You can send your message again.';
  if (code === SESSION_CODES.OPENING_ABSENT)
    return 'The channel deposit did not go through, so no funds moved. You can send your message again.';
  if (isChannelBlocker(code)) return channelBlockerMessage(code);
  if (code === SESSION_CODES.UNVERIFIED)
    return 'The local buyer could not verify this seller. Review the listing and buyer settings.';
  if (code === SESSION_CODES.LIMIT)
    return 'Review the per-request maximum and channel deposit limits in the buyer profile before sending.';
  if (code === SELLER_SELECTION_CODES.PRICE_ABOVE_BUDGET)
    return free
      ? 'No free seller is available right now. Wait or choose another model.'
      : 'No seller fits your price limits. Choose another model or review your budget.';
  if (
    code === SELLER_SELECTION_CODES.NO_CANDIDATES ||
    code === SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN ||
    code === SELLER_SELECTION_CODES.RATE_LIMITED ||
    code === FREE_EXECUTION_CODES.BUSY
  )
    return 'The seller is not available right now. Wait or choose another model.';
  if (code === FREE_EXECUTION_CODES.LIMIT)
    return "The request or response exceeded this seller's limits. Shorten the message or choose another model.";
  if (
    code === FREE_EXECUTION_CODES.DAILY_CAP ||
    code === FREE_EXECUTION_CODES.BUYER_CAP
  )
    return 'The seller has reached its free allowance. Try another model or come back later.';
  if (
    code === FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE &&
    reason === FREE_EXECUTION_STOP_REASONS.QUOTA_EXHAUSTED
  )
    return "The seller's model provider has reached its quota. Try another model or come back later.";
  if (
    code === FREE_EXECUTION_CODES.TIMEOUT ||
    (code === FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE &&
      reason === FREE_EXECUTION_STOP_REASONS.ENGINE_TIMEOUT)
  )
    return 'The seller did not finish in time. Shorten the message or choose another model.';
  if (
    code === FREE_EXECUTION_CODES.ENGINE ||
    code === FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE
  )
    return 'The seller could not continue the answer. Try another model or come back later.';
  if (code === FREE_EXECUTION_CODES.CANCELLED)
    return 'The answer was stopped. Any partial text is incomplete.';
  return 'The answer could not be verified. Check the seller connection before trying again.';
}
function walletFailure(row: Record<string, unknown>) {
  if (row[BUYER_API.NEVER_SENT_FIELD] !== true) return undefined;
  if (row.code === PAID_BUYER_CODES.PAYER_LOCKED)
    return new DesktopBuyerFailure(
      PAID_BUYER_CODES.PAYER_LOCKED,
      neverSentText(NEVER_SENT_REASON.PAYER_LOCKED),
      true,
      NEVER_SENT_REASON.PAYER_LOCKED,
    );
  if (row.code === PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE)
    return new DesktopBuyerFailure(
      PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
      'Not enough USDC to open a channel. Your message was not sent.',
      true,
    );
  return undefined;
}
function stoppedFailure({
  code,
  cooldownUntil,
  ...row
}: Record<string, unknown>) {
  if (
    row[BUYER_API.NEVER_SENT_FIELD] !== true ||
    code !== PAID_BUYER_CODES.SELLER_STOPPED ||
    typeof cooldownUntil !== 'number'
  )
    return undefined;
  const reason = stoppedSellerReason(minutesUntil(cooldownUntil));
  return isNeverSentReason(reason)
    ? new DesktopBuyerFailure(
        CHAT_FAILURE.NOT_SENT,
        neverSentText(reason),
        true,
        reason,
      )
    : undefined;
}
function unchargedFailure(code: unknown) {
  if (code === PAID_EXECUTION_CODES.INTERNAL)
    return new DesktopBuyerFailure(
      CHAT_FAILURE.CUT_UNCHARGED,
      MONEY_COPY.cutUncharged,
    );
  if (
    code === PAID_EXECUTION_CODES.ENGINE ||
    code === PAID_EXECUTION_CODES.UNSUPPORTED
  )
    return new DesktopBuyerFailure(CHAT_FAILURE.UNSERVED, MONEY_COPY.unserved);
  return new DesktopBuyerFailure(
    SESSION_CODES.REQUEST_DECLINED,
    explanation(SESSION_CODES.REQUEST_DECLINED, undefined, false),
  );
}
export function desktopBuyerFailure(
  value: unknown,
  policy: BuyerApiPolicy,
): Error {
  const row =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const neverSent = row[BUYER_API.NEVER_SENT_FIELD] === true;
  const uncharged = row[BUYER_API.UNCHARGED_FIELD] === true;
  if (
    neverSent &&
    isChannelBlocker(row.code) &&
    (uncharged || BLOCKERS_WITHOUT_CLAIM.includes(row.code))
  )
    return new DesktopBuyerFailure(
      row.code,
      channelBlockerMessage(row.code),
      true,
    );
  if (
    row.code === PAID_EXECUTION_CODES.EXPIRED &&
    row[BUYER_API.NEVER_SENT_FIELD] === true
  )
    return new DesktopBuyerFailure(
      PAID_EXECUTION_CODES.EXPIRED,
      'The seller quote expired before payment. Refresh the listing and send your message again.',
      true,
    );
  if (
    row.code === BUYER_API.TOKENIZER_UNAVAILABLE &&
    row[BUYER_API.NEVER_SENT_FIELD] === true
  )
    return new DesktopBuyerFailure(
      BUYER_API.TOKENIZER_UNAVAILABLE,
      'The app could not download or verify the files it needs to count tokens. Check your internet connection and try again. No payment was made.',
      true,
    );
  const known = walletFailure(row) ?? stoppedFailure(row);
  if (known) return known;
  if (uncharged && row[BUYER_API.NEVER_SENT_FIELD] === false)
    return unchargedFailure(row.code);
  if (
    row.code === PAID_EXECUTION_CODES.PEER &&
    row[BUYER_API.NEVER_SENT_FIELD] === true
  )
    return new DesktopBuyerFailure(
      PAID_EXECUTION_CODES.PEER,
      neverSentText(NEVER_SENT_REASON.SELLER_UNAVAILABLE),
      true,
      NEVER_SENT_REASON.SELLER_UNAVAILABLE,
    );
  const reportedCode =
    row.code === BUYER_API.CONTEXT_LENGTH_EXCEEDED &&
    row[BUYER_API.ERROR_CODE_FIELD] === FREE_EXECUTION_CODES.LIMIT &&
    typeof row[BUYER_API.NEVER_SENT_FIELD] === 'boolean'
      ? FREE_EXECUTION_CODES.LIMIT
      : row.code;
  const code = provenCode(reportedCode, uncharged, neverSent);
  const reasoned = neverSent
    ? neverSentReasonFailure(code, reportedCode, uncharged)
    : undefined;
  if (reasoned) return reasoned;
  if (code)
    return new DesktopBuyerFailure(
      code,
      explanation(code, row.reason, policy.maxAtomic === '0'),
      neverSent,
    );
  return neverSent
    ? new DesktopBuyerFailure(CHAT_FAILURE.NOT_SENT, NOT_SENT_TEXT, true)
    : new Error('Buyer did not complete the request');
}

function neverSentReasonFailure(
  code: BuyerCode | undefined,
  reportedCode: unknown,
  uncharged: boolean,
) {
  const reason = provenReasonOf(reportedCode, uncharged);
  if (!reason) return undefined;
  return new DesktopBuyerFailure(
    code ?? CHAT_FAILURE.NOT_SENT,
    neverSentText(reason),
    true,
    reason,
  );
}
