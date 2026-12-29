import type { PaidChannelBlocker } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const MINUTE_MS = 60_000;
const LISTING_CHANGED =
  'The selected seller or terms changed. Refresh the listing before sending.';
const messages = {
  [BUYER_KEY_CODES.REVIEW]:
    'A spending reservation needs review. Both Desktop and delegated clients are paused. Check payment status in Desktop.',
  [SESSION_CODES.OPENING_RETURNED]:
    'The deposit was refunded. Review the previous payment before authorizing a replacement.',
  [SESSION_CODES.EXPIRED]:
    'This payment channel has expired. Review its status before authorizing a replacement.',
  [SESSION_CODES.CLOSED]:
    'This payment channel has closed. Review its settlement before authorizing a replacement.',
  [SESSION_CODES.STATUS_UNKNOWN]:
    'Channel status could not be verified. Check payment status before sending.',
  [SESSION_CODES.REPLACEMENT_REQUIRED]:
    'Confirm the replacement channel and its deposit before sending.',
  [SESSION_CODES.BINDING]: LISTING_CHANGED,
  [SESSION_CODES.PRICE_CHANGED]: LISTING_CHANGED,
  [SESSION_CODES.LIMIT]:
    'The continuation limit is reached. Raise it before authorizing another channel.',
} satisfies Record<PaidChannelBlocker, string>;
export function channelBlockerMessage(code: PaidChannelBlocker) {
  return messages[code];
}
export const minutesUntil = (time: number) =>
  Math.max(1, Math.ceil((time - Date.now()) / MINUTE_MS));
export const stoppedSellerMessage = (minutes: number) =>
  `Seller paused for ${minutes} min: its bills looked too high.`;

export const UNVERIFIED_SELLER_MESSAGE =
  'Gyblos could not verify this seller on the network. Nothing was sent or charged. Try again in a moment.';
