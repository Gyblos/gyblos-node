export const MONEY_COPY = {
  unconfirmed:
    "We couldn't confirm your channel with this seller. This attempt was not sent or charged. Your deposit may already be in the channel.",
  notPrepared:
    'The payment could not be prepared. Your question was not sent or charged. Your deposit may already be in a channel.',
  noAnswer:
    "No answer arrived. We don't know yet if it was charged. Check your channels before sending it again.",
  cutUncharged:
    'The connection was cut before the seller answered. You were not charged. Send your message again.',
  unserved: "The seller can't serve this request. You were not charged.",
  freeAllowance:
    'The seller has reached its free allowance. Try another model or come back later.',
  creditNoAnswer:
    'No answer arrived. Your welcome credit covered this question, so nothing was charged to your wallet.',
  creditCut:
    'This answer was cut off. Your welcome credit covered it, so nothing was charged to your wallet.',
  chooseAgain:
    'Your model choice needs to be confirmed again. Your question was not sent or charged. Choose the model again, then send it.',
  modelUnavailable:
    "This model can't be used right now. Your question was not sent or charged. Choose another model, then send it.",
  paymentChecking:
    'An earlier payment is still being checked. Your question was not sent or charged. Review that payment in Billing, then send your question.',
  paidOff:
    'Paid models are off. Your question was not sent or charged. Turn on "Use paid models" in Billing or choose a free model, then send it.',
  restartApp:
    "The app couldn't prepare your question. Your question was not sent or charged. Restart the app, then send it again.",
  charged: (amount: string) =>
    'No answer arrived, but you were charged ' + amount + ' USDC.',
  confirming: (amount: string) => 'Up to ' + amount + ' more being confirmed',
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
