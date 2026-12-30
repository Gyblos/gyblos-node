// Owns the payments-upto catalogs: which port call a failure happened in, the fields of a seller's
// own payment description, and the ledger file bounds and timing.
import { LEGACY_TRANSACTION_SIZE_LIMIT } from '@solana/kit';
import {
  SOLANA_DEVNET_CAIP2,
  SOLANA_MAINNET_CAIP2,
  SOLANA_TESTNET_CAIP2,
} from '@x402/svm';
import { UPTO_WITHDRAW_STEPS } from 'x402-upto-metered';

import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

export const BUYER_OBSERVATION = {
  maxResponseBytes: 1024 * 1024,
  maxEvidenceReads: 32,
  maxOpeningReads: 8,
  reservedReads: 2,
  maxCloseChecks: 100,
  refundReadSlots: 50n,
} as const;
export const OPENING_EVIDENCE = {
  PROVEN: 'proven',
  ABSENT: 'absent',
  UNKNOWN: 'unknown',
} as const;
export type OpeningEvidence =
  (typeof OPENING_EVIDENCE)[keyof typeof OPENING_EVIDENCE];
export const CHANNEL_ACCOUNT = {
  payerOffset: 88n,
  statusOffset: 3,
  closureStartedOffset: 36,
} as const;
export const SELLER_SETTLED = 'gyblos:settled:amount';
export const SELLER_FINISHED = 'gyblos:finished';
export const SELLER_CLOSE_KEYS = ['batch:refund', 'batch:seal'] as const;
export const BATCH_BUYER_CHECKPOINTS = {
  DECLINED_REQUEST: 'gyblos:request:declined',
  OPENING_SENT: 'gyblos:opening:sent',
  OPENING_ABSENT: 'gyblos:opening:absent',
  OPENING_TRANSACTION: 'gyblos:opening:transaction',
  OPENING_VOUCHER: 'gyblos:opening:voucher',
  WITHDRAWAL: 'gyblos:withdrawal',
  WITHDRAWAL_INTENT: 'gyblos:withdrawal:intent',
  CLOSE_SETTLED: 'gyblos:close:settled',
  CLOSED_BY_OWNER: 'gyblos:close:owner',
} as const;
export const OPENING_REFUSED_PREFIX = 'refused:';
export const UPTO_BUYER_DISTINCT_PARTIES = 4;
export const MAX_HOLDS_PER_PUBLICATION = 16;
export const SESSION_NETWORKS = [
  SOLANA_DEVNET_CAIP2,
  SOLANA_TESTNET_CAIP2,
  SOLANA_MAINNET_CAIP2,
] as const;
export const BUYER_TRANSACTION_READ = 'getTransaction' as const;
export const BUYER_OBSERVATION_RPC_METHODS = [
  'getLatestBlockhash',
  'getSlot',
  'getGenesisHash',
  'getEpochInfo',
  'getSignaturesForAddress',
  BUYER_TRANSACTION_READ,
  'getAccountInfo',
  'getMultipleAccounts',
  'minimumLedgerSlot',
  'getFirstAvailableBlock',
  'isBlockhashValid',
] as const;
export const BUYER_SEND_TRANSACTION = 'sendTransaction' as const;
export const BUYER_RECOVERY_RPC_METHODS = [
  ...BUYER_OBSERVATION_RPC_METHODS,
  'getBlockTime',
  BUYER_SEND_TRANSACTION,
  'getSignatureStatuses',
] as const;
export const BUYER_CHANNELS_RPC_METHODS = [
  'getGenesisHash',
  'getProgramAccounts',
  'getMultipleAccounts',
] as const;
export const BUYER_CHANNELS_READ_MS = 5000;
export const BUYER_RPC_READ_DIAGNOSTICS = {
  component: 'buyer-rpc-read',
  operation: 'read',
  phases: BUYER_OBSERVATION_RPC_METHODS,
  codes: {
    UNREACHABLE: 'BUYER_RPC_READ_UNREACHABLE',
    REFUSED: 'BUYER_RPC_READ_REFUSED',
    RPC_ERROR: 'BUYER_RPC_READ_ERROR',
    INVALID: 'BUYER_RPC_READ_INVALID',
    TIMEOUT: 'BUYER_RPC_READ_TIMEOUT',
  },
} as const;
export const BUYER_RPC_READ_RETRY = { retries: 2, baseMs: 250 } as const;

// What a withdrawal run did with each open channel: the chain step taken, or why it waited.
export const WITHDRAW_STEPS = {
  ...UPTO_WITHDRAW_STEPS,
  // The seller may still claim it with the buyer's authorization; it is left alone until it cannot.
  CLAIMABLE: 'claimable',
  // This channel's step failed (its code says why); the run went on with the others.
  FAILED: 'failed',
} as const;
export type UptoBuyerWithdrawStep =
  (typeof WITHDRAW_STEPS)[keyof typeof WITHDRAW_STEPS];
export const WITHDRAW_PHASES = {
  POOL: 'pool',
  OPENING: 'opening',
  OBSERVATION: 'observation',
  WITHDRAWAL: 'withdrawal',
} as const;
export type WithdrawPhase =
  (typeof WITHDRAW_PHASES)[keyof typeof WITHDRAW_PHASES];

// Bound the SDK opening far below the journal capacity; use the SDK's Solana packet limit.
export const BATCH_OPENING_LIMITS = {
  bytes: 8 * 1024,
  transactionBytes: LEGACY_TRANSACTION_SIZE_LIMIT,
  transactionBase64Chars: Math.ceil(LEGACY_TRANSACTION_SIZE_LIMIT / 3) * 4,
} as const;
export const BATCH_OPENING_FUNDS = {
  tokenAccountBytes: 165,
  feePayerBytes: 0,
  lamportsPerSignature: 5_000n,
  microLamportsPerLamport: 1_000_000n,
} as const;

// Private catalog format, independent of wire/session record versions.
export const BATCH_POOL_VERSION = 1;
export const BATCH_JOURNAL = {
  codec: 'zstd-1',
  minBytes: 16 * 1024,
  level: 1,
  windowLog: 19,
} as const;
// Private block checkpoints do not change the native memo, voucher or existing v1 session record.
export const BATCH_BLOCK_STATE = { version: 2 } as const;
export const BATCH_QUESTION_STATE = {
  keepWhole: 64,
  keepReleased: 32,
  maxRows: 4096,
  idBytes: 6,
  chargeBytes: 3,
  maxCharge: 0xffffff,
  maxInterrupted: 256,
} as const;
// Closed generations stay in the same atomic journal; neither count nor bytes may grow without bound.
export const BATCH_RENEWAL_STATE = {
  version: 3,
  maxHistory: 32,
  keepClosed: 2,
  keepAbsent: 16,
  generationBytes: 192 * 1024,
  closingBytes: 4096,
  retiredWithdrawalBytes: 4096,
} as const;
export const BATCH_SCAN_STATE = {
  version: 2,
  maxBytes: 4096,
} as const;
export const BATCH_CHANNEL_STATUS = {
  ADVANCED: 'advanced',
} as const;

// Financial admission is active-channel bounded; a separate finite index retains closed-buyer proof.
export const BATCH_SELLER_REGISTRY = {
  version: 1,
  maxBuyers: 64,
  stateBytes: 128 * 1024,
} as const;

// Stable BatchError codes from the pinned @x402/svm SDK, which does not export its catalog.
export const BATCH_SDK_DIAGNOSTIC_CODES = [
  'invalid_batch_settlement_svm_payload_type',
  'invalid_batch_settlement_svm_payment_flow',
  'invalid_batch_settlement_svm_token_program',
  'invalid_batch_settlement_svm_voucher_signature',
  'invalid_batch_settlement_svm_channel_id_mismatch',
  'invalid_batch_settlement_svm_fee_payer_mismatch',
  'invalid_batch_settlement_svm_receiver_authorizer_mismatch',
  'invalid_batch_settlement_svm_receiver_binding_unavailable',
  'invalid_batch_settlement_svm_delegated_unauthenticated',
  'invalid_batch_settlement_svm_close_authorization',
  'invalid_batch_settlement_svm_close_amount_unsupported',
  'invalid_batch_settlement_svm_close_state',
  'invalid_batch_settlement_svm_channel_closing',
  'invalid_batch_settlement_svm_withdraw_delay_mismatch',
  'invalid_batch_settlement_svm_withdraw_delay_out_of_range',
  'invalid_batch_settlement_svm_cumulative_amount_mismatch',
  'invalid_batch_settlement_svm_cumulative_exceeds_deposit',
  'invalid_batch_settlement_svm_voucher_expiry',
  'invalid_batch_settlement_svm_setup_transaction',
  'invalid_batch_settlement_svm_settlement_simulation',
  'invalid_batch_settlement_svm_deposit_below_min_deposit',
  'invalid_batch_settlement_svm_channel_state',
  'invalid_batch_settlement_svm_refund_transaction',
  'invalid_batch_settlement_svm_payout_attribution_ambiguous',
  'transaction_failed',
  'settlement_pending',
  'duplicate_settlement',
] as const;

export const BATCH_SETTLE_CHAIN_ERRORS = {
  INSTRUCTION_ERROR: 'instruction_error',
  INSUFFICIENT_FUNDS_FOR_FEE: 'insufficient_funds_for_fee',
  BLOCKHASH_NOT_FOUND: 'blockhash_not_found',
  BLOCKHASH_EXPIRED: 'blockhash_expired',
  ACCOUNT_NOT_FOUND: 'account_not_found',
  INSUFFICIENT_FUNDS: 'insufficient_funds',
  OTHER: 'other',
} as const;
export type BatchSettleChainError =
  (typeof BATCH_SETTLE_CHAIN_ERRORS)[keyof typeof BATCH_SETTLE_CHAIN_ERRORS];
export const BATCH_SETTLE_MESSAGE_LIMITS = {
  scanCharacters: 4096,
} as const;

export const BATCH_POOL_DIAGNOSTICS = {
  component: 'buyer-pool',
  operation: 'recover',
  phase: 'catalog',
  code: 'BATCH_POOL_CATALOG_REFUSED',
} as const;

// Set on a seller opening failure whose release could not be written, so the host can record it
// separately while the opening failure stays the reported error.
export const OPENING_RELEASE_FAILED = Symbol.for(
  'gyblos.batch.openingReleaseFailed',
);
export const BATCH_TOP_UP_PENDING = 'batch:topup:';
export const SELLER_CHAIN_STALE = Symbol.for('gyblos.batch.sellerChainStale');
export const COMPUTE_BUDGET_INSTRUCTIONS = {
  setComputeUnitLimit: 2,
  setComputeUnitPrice: 3,
  limitBytes: 5,
  priceBytes: 9,
} as const;

export const BATCH_RENT_RECLAIM = {
  maxTxsPerSweep: 24,
  maxStatusFailures: 3,
  computeUnits: { base: 25_000, perChannel: 5_000 },
} as const;

export const SELLER_RENT_PHASES = {
  SCAN: 'scan',
  RECLAIM: 'reclaim',
  RECORD: 'record',
  SWEEP: 'sweep',
} as const;
export type SellerRentPhase =
  (typeof SELLER_RENT_PHASES)[keyof typeof SELLER_RENT_PHASES];

export const SELLER_RENT_SCHEDULE = {
  firstSweepMs: 60_000,
  sweepMs: 3_600_000,
  closeMs: 5_000,
} as const;
export const SELLER_RENT_STATE = {
  version: 1,
  maxBytes: 4_096,
} as const;
export const SELLER_RENT_DIAGNOSTICS = {
  component: 'seller-rent',
  operation: 'reclaim',
  codes: {
    scanFailed: 'SELLER_RENT_SCAN_FAILED',
    reclaimFailed: 'SELLER_RENT_RECLAIM_FAILED',
    recordFailed: 'SELLER_RENT_RECORD_FAILED',
    sweepFailed: 'SELLER_RENT_SWEEP_FAILED',
  },
} as const;

export const ARCHIVED_ABSENCE_PHASES = {
  ACCOUNT: 'account',
} as const;
export const ARCHIVED_ABSENCE_DIAGNOSTICS = {
  component: 'batch-archived-absence',
  operation: 'recover',
  codes: {
    accountUnreadable: 'ARCHIVED_ACCOUNT_UNREADABLE',
  },
} as const;

export const BATCH_OPENING_FAILURE = {
  FEE_PAYER_RENT: OPENING_STATUS.FEE_PAYER_RENT,
  FAILED: 'failed',
} as const;
export type BatchOpeningFailureReason =
  (typeof BATCH_OPENING_FAILURE)[keyof typeof BATCH_OPENING_FAILURE];
export const FAILED_OPENING_SCAN_LIMIT = 100;
