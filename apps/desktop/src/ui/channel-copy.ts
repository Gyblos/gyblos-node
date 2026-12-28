import type { ChannelCloseFailure } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_REFUND_TEXT,
} from '@gyblos/protocol/payment-session';

import {
  CHANNEL_CLOSE_OUTCOME,
  type DesktopChannelClose,
} from '../channels-model';
import { usdcDigits } from '../funding/model';

export const CHANNEL_COPY = {
  help: "Each seller you pay gets its own channel with a deposit. What you don't use comes back to your wallet on its own after the channel ends.",
  empty: 'No channels yet. Your first paid request opens one with its seller.',
  stop: 'Stop is on: no new channels open. Requests use only the open channels below.',
  needSol:
    'A channel needs a little SOL for the network fee to return its deposit. It retries on its own once SOL arrives.',
  uncertain:
    'Checking last payment: the buyer is confirming the last payment with this seller. It resolves on its own; paid requests to that seller wait until then.',
  returnedKept: 'Returned channels stay here for 24 hours.',
  explorer: 'See all channels in the Explorer',
  learnMore: 'Learn more',
  openingPending: 'The channel is still opening. Check again later.',
  openingReady: 'Channel open. You can use this seller.',
  openingReturned: (amount: string) =>
    'Deposit returned, ' + usdcDigits(amount) + ' USDC back in your wallet',
  checking: 'Checking channels…',
  unavailable: 'Not available yet',
  noneOpen: 'No open channels.',
  heldForSellers: ' USDC held for sellers',
  openingOnly: ' USDC opening, not confirmed yet',
  openingOnlyDetail: 'Not confirmed yet, ',
  openingFigure: ' opening',
  openingMore: ' more opening',
  recoverExplain:
    'This channel ended and its deposit is ready to come back, but your wallet has no SOL for the network fee. It retries on its own once SOL arrives.',
  recoverAddSol: (fee: string) =>
    'Add at least ' +
    fee +
    ' to your wallet. Try again only makes it retry sooner.',
  closeTitle: 'Close this channel?',
  closeExplain: (minutes: number) =>
    "The seller is asked to settle now and your refund arrives right away. If the seller doesn't answer, your wallet closes the channel on chain: the seller has " +
    minutes +
    ' minutes to claim what you already spent, then the rest comes back to your wallet. This needs a small SOL network fee.',
  returnedUnknown: SESSION_REFUND_TEXT.NOT_SHOWN,
  refundLost: SESSION_REFUND_TEXT.LOST,
  closeDone: (refundedAtomic: string | null, lost?: boolean) => {
    if (refundedAtomic !== null)
      return (
        'Channel closed, ' +
        usdcDigits(refundedAtomic) +
        ' USDC back to your wallet'
      );
    return lost
      ? 'Channel closed. ' + SESSION_REFUND_TEXT.LOST
      : SESSION_REFUND_TEXT.NOT_SHOWN;
  },
  closeNoAnswer: (minutes: number) =>
    "The seller didn't answer. The rest of your deposit comes back in about " +
    minutes +
    ' minutes',
  closeFailed: 'Could not close this channel. Try again in a moment.',
  closeBusy:
    'A request is in flight with this seller, so nothing was closed. Try again when it finishes.',
  closeUncertain:
    'This channel has an uncertain payment, so nothing was closed. Try again once the last payment is confirmed.',
  closeOpening:
    'This channel is still opening, so nothing was closed. Try again in a minute.',
  closeNoChannel:
    'This seller has no open channel any more, so nothing was closed.',
  closeNotRunning:
    "The buyer isn't running, so nothing was closed. Start it and try again.",
  returning: (returnsAtomic: string) =>
    'Returning ' + usdcDigits(returnsAtomic) + ' USDC to your wallet',
  retryFailed: 'Could not retry now. It retries on its own once SOL arrives.',
} as const;

const REFUSALS: Partial<Record<ChannelCloseFailure, string>> = {
  [SESSION_CODES.BUSY]: CHANNEL_COPY.closeBusy,
  [SESSION_CODES.UNVERIFIED]: CHANNEL_COPY.closeUncertain,
  [SESSION_CODES.OPENING_PENDING]: CHANNEL_COPY.closeOpening,
  [SESSION_CODES.INVALID]: CHANNEL_COPY.closeNoChannel,
};
export function channelCloseMessage(result: DesktopChannelClose | null) {
  if (result?.outcome === CHANNEL_CLOSE_OUTCOME.NOT_RUNNING)
    return CHANNEL_COPY.closeNotRunning;
  if (result?.outcome !== CHANNEL_CLOSE_OUTCOME.FAILED)
    return CHANNEL_COPY.closeFailed;
  return REFUSALS[result.code] ?? CHANNEL_COPY.closeFailed;
}
