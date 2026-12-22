export const MONEY_COPY = {
  unconfirmed:
    "We couldn't confirm your channel with this seller. This attempt was not sent or charged. Your deposit may already be in the channel.",
  notPrepared:
    'The payment could not be prepared. Your question was not sent or charged. Your deposit may already be in a channel.',
  noAnswer:
    "No answer arrived. We don't know yet if it was charged. Check your channels before sending it again.",
  channelCheck:
    "We couldn't check your channel with this seller. Try again in a minute, or choose another seller.",
  channelCheckLabel: 'Could not check',
  channelCheckDetail:
    "We couldn't check your channel with this seller. Try again in a minute.",
  noBalance: 'No USDC in your wallet',
  spent: 'Current chat session and API keys',
  spentReview: "Can't be shown while a payment is being checked",
  spentUnreadable: 'Spending could not be read',
} as const;
