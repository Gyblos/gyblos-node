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
  closeDone: (refundedAtomic: string) =>
    'Channel closed · ' +
    usdcDigits(refundedAtomic) +
    ' USDC back to your wallet',
  closeNoAnswer: (minutes: number) =>
    "The seller didn't answer · the rest of your deposit comes back in about " +
    minutes +
    ' minutes',
  closeFailed: 'Could not close this channel. Try again in a moment.',
  returning: (returnsAtomic: string) =>
    'Returning ' + usdcDigits(returnsAtomic) + ' USDC to your wallet',
  retryFailed: 'Could not retry now. It retries on its own once SOL arrives.',
} as const;
