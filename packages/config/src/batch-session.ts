const OPERATION_MS = 20 * 1000;
const OPENING_CONFIRM_MS = 30 * 1000;
// The seller's opening steps bounded by operationMs: verify the first deposit, observe, settle and verify
// the opened voucher.
const OPENING_OPERATIONS = 4;
const OPEN_MARGIN_MS = 10 * 1000;
const CLOSE_OPERATIONS = 5;
const TOP_UP_OPERATIONS = 3;

// Operator defaults for capped client-signed batch sessions; thresholds never change a buyer's price.
export const BATCH_SESSION_DEFAULTS = {
  millisecondsPerSecond: 1000,
  withdrawDelaySeconds: 900,
  idleMs: 10 * 60 * 1000,
  unusedIdleMs: 60 * 60 * 1000,
  minSettlementAtomic: '10000',
  pollMs: 15 * 1000,
  chainStaleMs: 5 * 60 * 1000,
  expiredCheckMs: 60 * 1000,
  startupSpacingMs: 1000,
  reconciliationRows: 4,
  openingProbeMs: 5_000,
  reconciliationBackoffIntervals: 8,
  expiredWithdrawAfterMs: 10 * 60 * 1000,
  operationMs: OPERATION_MS,
  sellerProofAttempts: 4,
  sellerProofAttemptMs: 3 * 1000,
  sellerProofRetryMs: 1000,
  cutQuestionProofMs: 4 * 1000,
  doubtRetryMs: 1000,
  doubtRetryMaxMs: 60 * 1000,
  // After this seller sent a deposit, how long it keeps looking for the channel a slow RPC has not
  // shown yet, and how often, before answering unavailable.
  openingConfirmMs: OPENING_CONFIRM_MS,
  openingConfirmPollMs: 2 * 1000,
  openingConfirmFirstPollMs: 300,
  openingProgressMs: 5 * 1000,
  openingHeldMs: 10 * 60 * 1000,
  openingQuoteMs: 10 * 1000,
  busyResendMs: 500,
  busyResendMaxMs: 2 * 1000,
  idleCloseBusyMs: 30 * 1000,
  balanceLooks: 10,
  freedDepositMs: 15 * 1000,
  // How long a buyer waits for OPEN: the seller's whole opening window and a margin for the transport.
  // Dropping the connection earlier loses the reply to an opening the seller still completes.
  openMs:
    OPENING_OPERATIONS * OPERATION_MS + OPENING_CONFIRM_MS + OPEN_MARGIN_MS,
  topUpMs:
    TOP_UP_OPERATIONS * OPERATION_MS + OPENING_CONFIRM_MS + OPEN_MARGIN_MS,
  closeMs: CLOSE_OPERATIONS * OPERATION_MS + OPEN_MARGIN_MS,
  maxOpeningConfirmMs: 120 * 1000,
  closedConfirmMs: 60 * 1000,
  settledRecheckSeconds: 5,
  maxPendingOperations: 32,
  maxActiveRequests: 500,
  maxSessions: 16,
  maxWalletChannels: 99,
  maxChannels: 5,
  poolBytes: 128 * 1024,
  saltBytes: 8,
  maxRequests: 128,
  maxChannelRequests: 65_536,
  // Soft checkpoint target measured with the pinned tokenizer; an indivisible prefix can be larger.
  blockTargetTokens: 64,
  firstWindowBlockTargetTokens: 8,
  earlyBlockMaxInFlight: 128,
  stateBytes: 512 * 1024,
  minDepositAtomic: '10000',
  minDepositUsdc: '0.01',
  maxDepositAtomic: '1000000',
  maxChannelDepositAtomic: '5000000',
  maxChannelTopUps: 16,
  topUpExpiryMs: 5 * 60 * 1000,
  minLifetimeMs: 5 * 60 * 1000,
  maxLifetimeMs: 24 * 60 * 60 * 1000,
  maxWithdrawDelaySeconds: 3600,
  automaticChannels: true,
} as const;

export const CHANNEL_RECHARGE = {
  minimumShare: 4n,
  pauseMs: 60 * 1000,
  quietPollMs: 200,
  questionWaitMs: 60 * 1000,
  settleMs: 3 * 60 * 1000,
  attempts: 2,
} as const;

export const SELLER_IDLE_PLACE = {
  quietMs: 10 * 60 * 1000,
  maxCloses: 16,
  windowMs: 60 * 60 * 1000,
} as const;

export const BUYER_IDLE_CLOSES = {
  maxCloses: 10,
  windowMs: 10 * 60 * 1000,
} as const;

export const SELLER_LONG_REQUESTS = {
  windowMs: 60 * 60 * 1000,
  unpaidBudgetMs: 10 * 60 * 1000,
  maxBuyers: 1024,
  maxCuts: 8,
} as const;

export function channelDepositInRange(atomic: bigint) {
  return (
    atomic >= BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic) &&
    atomic <= BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic)
  );
}
export const BUYER_DEPOSIT_MINIMUM_HINT = `Set channels.deposit_usdc to at least "${BATCH_SESSION_DEFAULTS.minDepositUsdc}" to open a payment channel.`;

export const NO_SPENDING_CAP_ATOMIC = '18446744073709551615';
const BUYER_SESSION_CLOCK_MARGIN_MS = 10 * 60 * 1000;
export const BUYER_SESSION_RETIRED_DEFAULT_LIFETIME_MS = 3_600_000;
// Written by guided buyer setup. The separate request ceiling still controls spending.
export const BUYER_SESSION_DEFAULT_POLICY = {
  depositAtomic: BATCH_SESSION_DEFAULTS.maxDepositAtomic,
  renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
  lifetimeMs:
    BATCH_SESSION_DEFAULTS.maxLifetimeMs - BUYER_SESSION_CLOCK_MARGIN_MS,
} as const;
