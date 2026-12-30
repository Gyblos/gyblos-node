import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { UNVERIFIED_SELLER_MESSAGE } from '@gyblos/node/buyer-channel-message';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { FREE_BUYER_CODES, PAID_BUYER_CODES } from './constants';
import type { ChatErrorCode } from './free-sse';

const NO_SELLER = 'No seller is available for this model right now.';
const reasons: Partial<Record<ChatErrorCode, string>> = {
  [SELLER_SELECTION_CODES.INVALID]: 'The seller selection input was invalid.',
  [SELLER_SELECTION_CODES.NO_CANDIDATES]: NO_SELLER,
  [SELLER_SELECTION_CODES.RATE_LIMITED]: NO_SELLER,
  [SELLER_SELECTION_CODES.UNVERIFIED]: UNVERIFIED_SELLER_MESSAGE,
  [SELLER_SELECTION_CODES.PRICE_ABOVE_BUDGET]:
    'No seller fits the configured price limits.',
  [SELLER_SELECTION_CODES.LEVEL_UNSUPPORTED]:
    'No seller serves this model at the configured reasoning level.',
  [SELLER_SELECTION_CODES.PINNED_REJECTED]:
    'The pinned seller cannot serve this request.',
  [SELLER_SELECTION_CODES.PINNED_IN_COOLDOWN]:
    'The pinned seller is cooling down.',
  [FREE_BUYER_CODES.INVALID]: 'The request was invalid.',
  [FREE_BUYER_CODES.CANCELLED]: 'The request was cancelled before it was sent.',
  [FREE_BUYER_CODES.UNAVAILABLE]:
    'No seller offer is available for this model.',
  [FREE_BUYER_CODES.CONFIG]:
    'The buyer needs configuration before serving requests.',
  [FREE_BUYER_CODES.BUSY]: 'The buyer is busy with another request.',
  [FREE_BUYER_CODES.INTERNAL]: 'The buyer hit an internal error.',
  [FREE_BUYER_CODES.TOO_LARGE]:
    "The request or the answer exceeded this endpoint's size limit.",
  [FREE_BUYER_CODES.TIMEOUT]: 'The request timed out.',
  [FREE_BUYER_CODES.MODEL]: 'This endpoint does not serve the requested model.',
  [FREE_EXECUTION_CODES.INVALID]: 'The execution request was invalid.',
  [FREE_EXECUTION_CODES.VERSION]: 'The execution version is not supported.',
  [FREE_EXECUTION_CODES.LIMIT]:
    "The request or response exceeded the seller's limits.",
  [FREE_EXECUTION_CODES.BINDING]:
    'The execution binding did not match the request.',
  [FREE_EXECUTION_CODES.SIGNATURE]: 'The execution signature was invalid.',
  [FREE_EXECUTION_CODES.EXPIRED]: "The seller's quote expired before use.",
  [FREE_EXECUTION_CODES.PEER]:
    'The seller could not be reached at its verified identity or allowed route.',
  [FREE_EXECUTION_CODES.REPLAY]: 'The execution proof was already used.',
  [FREE_EXECUTION_CODES.NOT_FREE]:
    'The seller no longer serves this model for free.',
  [FREE_EXECUTION_CODES.DAILY_CAP]:
    'The seller has reached its free allowance for today.',
  [FREE_EXECUTION_CODES.BUYER_CAP]:
    "This buyer has reached the seller's free allowance.",
  [FREE_EXECUTION_CODES.UNSUPPORTED]:
    'The seller does not support this execution.',
  [FREE_EXECUTION_CODES.BUSY]: 'The seller is busy with other requests.',
  [FREE_EXECUTION_CODES.ENGINE]: "The seller's engine is unavailable.",
  [FREE_EXECUTION_CODES.TIMEOUT]: 'The seller did not finish in time.',
  [FREE_EXECUTION_CODES.CANCELLED]: 'The answer was stopped before completion.',
  [FREE_EXECUTION_CODES.INTERNAL]: 'The seller hit an internal error.',
  [FREE_EXECUTION_CODES.SELLER_CANNOT_CONTINUE]:
    'The seller could not continue the answer.',
  [PAID_EXECUTION_CODES.INVALID]: 'The execution request was invalid.',
  [PAID_EXECUTION_CODES.VERSION]: 'The execution version is not supported.',
  [PAID_EXECUTION_CODES.LIMIT]:
    "The request or response exceeded the seller's limits.",
  [PAID_EXECUTION_CODES.BINDING]:
    'The execution binding did not match the request.',
  [PAID_EXECUTION_CODES.SIGNATURE]: 'The execution signature was invalid.',
  [PAID_EXECUTION_CODES.EXPIRED]: "The seller's quote expired before use.",
  [PAID_EXECUTION_CODES.PEER]:
    'The seller could not be reached at its verified identity or allowed route.',
  [PAID_EXECUTION_CODES.REPLAY]: 'The execution proof was already used.',
  [PAID_EXECUTION_CODES.NOT_PAID]: "The seller's quote is not a paid offer.",
  [PAID_EXECUTION_CODES.UNSUPPORTED]:
    'The seller does not support this execution.',
  [PAID_EXECUTION_CODES.BUSY]: 'The seller is busy with other requests.',
  [PAID_EXECUTION_CODES.ENGINE]: "The seller's engine is unavailable.",
  [PAID_EXECUTION_CODES.TIMEOUT]: 'The request timed out.',
  [PAID_EXECUTION_CODES.CANCELLED]: 'The answer was stopped before completion.',
  [PAID_EXECUTION_CODES.INTERNAL]: 'The seller hit an internal error.',
  [PAID_EXECUTION_CODES.SELLER_CANNOT_CONTINUE]:
    'The seller could not continue the answer.',
  [PAID_EXECUTION_CODES.PAYMENT_MISMATCH]:
    'The seller reported that the payment did not match the quote.',
  [PAID_EXECUTION_CODES.PAYMENT_REJECTED]:
    'The seller reported that the payment was rejected.',
  [PAID_EXECUTION_CODES.PAYMENT_UNAVAILABLE]:
    'The seller reported that the payment was unavailable.',
  [PAID_EXECUTION_CODES.BUDGET_EXHAUSTED]:
    'The request exceeded the allowed budget.',
  [PAID_BUYER_CODES.TOKENIZER]: "The buyer's tokenizer is unavailable.",
  [PAID_BUYER_CODES.SELLER_PAUSED]:
    'This seller is not taking your paid questions right now. It takes them again within an hour.',
  [PAID_BUYER_CODES.SELLER_STOPPED]: NO_SELLER,
  [PAID_BUYER_CODES.UNRESOLVED]: 'An earlier payment still needs recovery.',
  [PAID_BUYER_CODES.UNAVAILABLE]:
    'No paid seller offer is available for this model.',
  [PAID_BUYER_CODES.UNSUPPORTED]:
    'This buyer is not configured to pay sellers.',
  [PAID_BUYER_CODES.BUSY]: 'Another paid request is still running.',
  [PAID_BUYER_CODES.UNAUTHORIZED]:
    'This API key was not issued by this Gyblos buyer or is for the other network. If you use the Gyblos app, press Connect again there.',
  [PAID_BUYER_CODES.PAYER_LOCKED]: "The buyer's payer is locked.",
  [PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE]:
    'The wallet cannot fund the channel deposit; fund its deposit_address and resend the request.',
  [PAID_BUYER_CODES.BALANCE_FREEING]:
    'Your question was not sent: an idle channel could not be checked or closed in time to free its deposit, and that channel may still be closing. Send again later, or close it with `gyblos buyer channels close`.',
  [SESSION_CODES.OPENING_ABSENT]: 'The payment channel could not be opened.',
  [SESSION_CODES.OPENING_PENDING]: 'The payment channel is not confirmed yet.',
  [SESSION_CODES.OPENING_RETURNED]: 'The payment channel did not open.',
  [SESSION_CODES.REQUEST_DECLINED]:
    'The seller declined this request on the payment channel.',
  [SESSION_CODES.INVALID]: 'The payment channel request was invalid.',
  [SESSION_CODES.BINDING]:
    'The seller or its terms do not match the payment channel.',
  [SESSION_CODES.PRICE_CHANGED]: "The seller's price changed.",
  [SESSION_CODES.BUSY]: 'The payment channel is busy with another question.',
  [SESSION_CODES.CLOSED]: 'The payment channel has closed.',
  [SESSION_CODES.EXPIRED]: 'The payment channel has expired.',
  [SESSION_CODES.REPLACEMENT_REQUIRED]:
    'The payment channel must be replaced before this question can be sent.',
  [SESSION_CODES.STATUS_UNKNOWN]:
    'The payment channel status could not be verified.',
  [SESSION_CODES.LIMIT]:
    'The payment channel or a spending limit cannot cover this question.',
  [SESSION_CODES.UNVERIFIED]:
    'The payment channel could not be verified. Check it with `gyblos buyer channels`.',
  [SESSION_CODES.UNAVAILABLE]:
    'The payment channel could not be prepared or checked.',
  [SESSION_CODES.FEE_PAYER_RENT]:
    'The seller cannot open payment channels right now because its fee payer is short of SOL.',
  [BUYER_ROUTING_CODES.INVALID]: 'The routing input was invalid.',
  [BUYER_ROUTING_CODES.BUSY]: 'The selected seller or channel is busy.',
  [BUYER_ROUTING_CODES.QUEUE_TIMEOUT]:
    "The request waited too long in the buyer's queue.",
};
const DECLINED_UNCHARGED =
  'The seller declined this question and charged nothing. Ask again.';
const UNSERVED_UNCHARGED =
  "The seller can't serve this request. You were not charged.";
const UNSERVED: ReadonlySet<ChatErrorCode> = new Set([
  PAID_EXECUTION_CODES.UNSUPPORTED,
  PAID_EXECUTION_CODES.ENGINE,
]);
export const chatErrorReason = (
  code: ChatErrorCode,
  uncharged = false,
): string | undefined => {
  if (uncharged && code === SESSION_CODES.REQUEST_DECLINED)
    return DECLINED_UNCHARGED;
  if (uncharged && UNSERVED.has(code)) return UNSERVED_UNCHARGED;
  return Object.hasOwn(reasons, code) ? reasons[code] : undefined;
};
