// SDK construction for startup-owned single sessions; restoring never replaces a durable financial attempt.
import type { createSolanaRpc, KeyPairSigner } from '@solana/kit';
import { toFacilitatorSvmSigner, type FacilitatorSvmSigner } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { TIMEOUTS } from '@gyblos/config';
import { canonicalJson } from '@gyblos/protocol';
import {
  OPENING_STATUS,
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';

import { channelAccountExists } from './batch-archived-absence';
import {
  selfFundedOpeningFunds,
  type OpeningsInProgress,
} from './batch-opening-funds';
import { batchOpeningAbsent, isOpeningFailure } from './batch-opening-proof';
import { requireVerifiedPayer } from './batch-sdk-diagnostics';
import { cachedAccountReads } from './batch-session-account-cache';
import { createBatchBuyer } from './batch-session-buyer';
import { openingFor, requirementsFor, termsFor } from './batch-session-checks';
import { batchFacilitatorFor } from './batch-session-facilitator';
import { renewBatchSession } from './batch-session-renewal';
import { createBatchSeller } from './batch-session-seller';
import { inspectBatchSession } from './batch-session-state';
import type { BatchStore } from './batch-session-store';
import type {
  AwaitedQuestions,
  BatchBuyerBackend,
  BatchBuyerOptions,
  BatchPaths,
  BatchSellerBackend,
  BatchSellerOptions,
  SellerChannels,
} from './batch-session-types';
import { waitBatch } from './batch-session-wait';
import { paymentTokenBalance } from './buyer-funding';
import { readTogether } from './buyer-observation-rpc';
import {
  createBuyerObservationRpc,
  createBuyerRecoveryRpc,
} from './buyer-observation-transport';
import {
  refundAccountMissing,
  restoreRefundAccount,
} from './buyer-refund-account';
import { resolveAbsentBatchOpening } from './channel-reconcile-evidence-absence';
import { storedSettlementLanded } from './channel-reconcile-evidence-landed';
import { neverLandedOpenings } from './channel-reconcile-evidence-never-landed';
import {
  batchSessionObserver,
  type BatchObserverOptions,
} from './channel-reconcile-evidence-observer';
import { renewalSettlementReader } from './channel-reconcile-settlement-readers';
import { BATCH_OPENING_FAILURE, BATCH_OPENING_LIMITS } from './constants';
import { assertFeeWire, limitedFeePayer } from './fee-payer';
import {
  rateLimitedFacilitatorRpc,
  rateLimitedSolanaRpc,
} from './rpc-rate-limit';
import { verifyPaymentNetwork } from './seller-network';

interface Options {
  paths: BatchPaths;
  rpcUrl: string;
  now?: () => number;
  rpc?: BatchObserverOptions['rpc'];
  // How long one SDK or RPC operation is awaited (BATCH_SESSION_DEFAULTS.operationMs by default).
  operationMs?: number;
  // After a deposit was sent, how long its channel is looked for (BATCH_SESSION_DEFAULTS.openingConfirmMs by default).
  openingConfirmMs?: number;
}
async function compatible(options: Options, terms: PaymentSessionTerms) {
  termsFor(terms);
  const existing = await inspectBatchSession(options.paths);
  if (existing && canonicalJson(existing.terms) !== canonicalJson(terms))
    return sessionFail(SESSION_CODES.BINDING);
  return existing;
}
async function openingStatusOf(
  store: BatchStore,
  current: ReturnType<typeof batchSessionObserver>,
  rpc: ReturnType<typeof createSolanaRpc>,
  signal: AbortSignal,
) {
  const record = store.read();
  if (!record.opening) return OPENING_STATUS.UNKNOWN;
  if (await current.opening(record.opening, signal))
    return OPENING_STATUS.PRESENT;
  signal.throwIfAborted();
  if (!(await resolveAbsentBatchOpening(store, rpc, signal)))
    return OPENING_STATUS.UNKNOWN;
  const proof = batchOpeningAbsent(store.read());
  return proof &&
    isOpeningFailure(proof) &&
    proof.reason === BATCH_OPENING_FAILURE.FEE_PAYER_RENT
    ? OPENING_STATUS.FEE_PAYER_RENT
    : OPENING_STATUS.ABSENT;
}

function provenDeposit(
  options: BatchObserverOptions,
): NonNullable<BatchBuyerOptions['chainDeposit']> {
  const proof = batchSessionObserver(options);
  return async (channelId, signal) => {
    const found = await proof.chainStatus(channelId, signal);
    return (
      found && {
        open: found.status === UPTO_CHANNEL_ACCOUNT.statuses.OPEN,
        depositAtomic: String(found.deposit),
        blockHeight: found.height,
      }
    );
  };
}

const finalizedHints =
  (rpc: ReturnType<typeof createSolanaRpc>): BatchBuyerOptions['hints'] =>
  async () => {
    const abortSignal = AbortSignal.timeout(TIMEOUTS.rpc);
    const final = { commitment: 'finalized' } as const;
    const [block, slot] = await readTogether(
      rpc.getLatestBlockhash(final).send({ abortSignal }),
      rpc.getSlot(final).send({ abortSignal }),
    );
    return {
      blockhash: block.value.blockhash,
      lastValidBlockHeight: String(block.value.lastValidBlockHeight),
      slot: String(slot),
    };
  };

interface BuyerBackendOptions extends Options {
  payer: KeyPairSigner;
  awaited?: AwaitedQuestions;
  absenceRpc?: BatchObserverOptions['rpc'];
}

export function openBatchBuyerBackend(
  options: BuyerBackendOptions,
): BatchBuyerBackend {
  const rpc = options.rpc ?? createBuyerObservationRpc(options.rpcUrl);
  const absenceRpc = options.absenceRpc ?? rpc;
  let observer: ReturnType<typeof batchSessionObserver> | undefined;
  const renewal = renewalSettlementReader(options);
  return {
    inspect: () => inspectBatchSession(options.paths),
    async availableBalance(terms, signal, unconfirmed) {
      if (terms.buyer !== options.payer.address) return null;
      const [, balance] = await readTogether(
        verifyPaymentNetwork(rpc, terms.network),
        paymentTokenBalance(rpc, terms, signal, unconfirmed),
      );
      return balance;
    },
    async renew(expected, terms, switchSeller, retire, pooled, width) {
      if (options.payer.address !== terms.buyer || switchSeller)
        return sessionFail(SESSION_CODES.BINDING);
      const existing = await inspectBatchSession(options.paths);
      if (!existing) return sessionFail(SESSION_CODES.UNAVAILABLE);
      await renewBatchSession({
        paths: options.paths,
        expectedChannelId: expected,
        terms,
        retire: retire ?? false,
        pooled: pooled ?? false,
        maxInFlight: width,
        now: options.now ?? Date.now,
        awaited: options.awaited,
        observe: (id) => renewal(existing.terms, id),
        channelExists: (id, minSlot) =>
          channelAccountExists(
            absenceRpc,
            id,
            terms.network,
            undefined,
            minSlot,
          ),
      });
    },
    async create(terms: PaymentSessionTerms): Promise<SessionBuyer> {
      if (options.payer.address !== terms.buyer)
        return sessionFail(SESSION_CODES.BINDING);
      const existing = await compatible(options, terms);
      const missing = refundAccountMissing(rpc, terms, existing).catch(
        () => false,
      );
      await verifyPaymentNetwork(rpc, terms.network);
      if (await missing)
        await restoreRefundAccount(
          options.rpc ?? createBuyerRecoveryRpc(options.rpcUrl),
          options.payer,
          terms,
        ).catch(() => undefined);
      const current = batchSessionObserver({ ...options, terms });
      const buyer = await createBatchBuyer({
        maxInFlight: existing?.blockWindow,
        terms,
        paths: options.paths,
        payer: options.payer,
        now: options.now ?? Date.now,
        awaited: options.awaited,
        openingStatus: (store, signal) =>
          openingStatusOf(store, current, absenceRpc, signal),
        chainDeposit: provenDeposit({ ...options, terms, rpc: absenceRpc }),
        hints: finalizedHints(absenceRpc),
      });
      observer = current;
      return buyer;
    },
    observe: async (channelId: string, signal?: AbortSignal) =>
      observer?.settlement(channelId, signal) ??
      sessionFail(SESSION_CODES.UNAVAILABLE),
    settledOnChain: (signal) => storedSettlementLanded(options, signal),
  };
}
async function firstProof(
  facilitator: ReturnType<typeof batchFacilitatorFor>,
  terms: PaymentSessionTerms,
  payload: string,
) {
  if (Buffer.byteLength(payload) > BATCH_OPENING_LIMITS.bytes)
    return sessionFail(SESSION_CODES.LIMIT);
  const opening = openingFor(JSON.parse(payload), terms);
  try {
    assertFeeWire(opening.deposit.transaction, terms.feePayer);
  } catch {
    return sessionFail(SESSION_CODES.UNVERIFIED);
  }
  const requirements = await requirementsFor(terms);
  const unused = async () => sessionFail(SESSION_CODES.UNAVAILABLE);
  const verifier = await facilitator(
    {
      get: async () => undefined,
      set: unused,
      delete: unused,
      setIfAbsent: unused,
      deleteIfEquals: unused,
    },
    undefined,
  );
  const verified = await waitBatch(
    verifier.verify(
      { x402Version: 2, accepted: requirements, payload: opening },
      requirements,
    ),
  );
  requireVerifiedPayer(verified, terms.buyer);
  return opening;
}
function requireSellerKeys(
  keys: { feePayer: KeyPairSigner; authorizer: KeyPairSigner },
  terms: PaymentSessionTerms,
) {
  if (
    keys.feePayer.address !== terms.feePayer ||
    keys.authorizer.address !== terms.authorizer
  )
    sessionFail(SESSION_CODES.BINDING);
}
function chainReads(
  observer: ReturnType<typeof batchSessionObserver>,
  accounts: ReturnType<typeof cachedAccountReads>,
): Pick<BatchSellerOptions, 'chainStatus' | 'chainDeposit'> {
  return {
    chainStatus: async (channelId) => {
      const found = await observer.chainStatus(channelId);
      void accounts.refresh().catch(() => {});
      return found;
    },
    chainDeposit: async (channelId) => {
      const found = await observer.chainStatus(channelId);
      await accounts.refresh();
      return found?.status === UPTO_CHANNEL_ACCOUNT.statuses.OPEN
        ? String(found.deposit)
        : undefined;
    },
  };
}
interface SellerBackendOptions extends Options {
  blockWindow?: number;
  feePayer: KeyPairSigner;
  authorizer: KeyPairSigner;
  signer?: FacilitatorSvmSigner;
  channels?: SellerChannels;
  openingsInProgress?: OpeningsInProgress;
}
function requireSellerWindow(window?: number, limit = 1) {
  if (
    window !== undefined &&
    (!Number.isSafeInteger(window) || window < 2 || window > limit)
  )
    return sessionFail(SESSION_CODES.LIMIT);
}
export function openBatchSellerBackend(
  options: SellerBackendOptions,
): BatchSellerBackend {
  const inProgress = options.openingsInProgress ?? { count: 0 };
  const signer =
    options.signer ??
    toFacilitatorSvmSigner(
      limitedFeePayer(options.feePayer),
      rateLimitedFacilitatorRpc(options.rpcUrl),
    );
  const openingFunds = (terms: PaymentSessionTerms) =>
    selfFundedOpeningFunds({
      rpc: options.rpc ?? rateLimitedSolanaRpc(options.rpcUrl),
      feePayer: terms.feePayer,
      inProgress,
    });
  const renewal = renewalSettlementReader(options);
  return {
    inspect: () => inspectBatchSession(options.paths),
    async renew(expectedChannelId, terms, payload, blockWindow) {
      requireSellerWindow(blockWindow, options.blockWindow);
      requireSellerKeys(options, terms);
      const existing = await inspectBatchSession(options.paths);
      if (!existing) return sessionFail(SESSION_CODES.UNAVAILABLE);
      await firstProof(batchFacilitatorFor(signer, terms), terms, payload);
      await renewBatchSession({
        paths: options.paths,
        expectedChannelId,
        terms,
        now: options.now ?? Date.now,
        awaited: () => [],
        maxInFlight: blockWindow ?? 1,
        observe: (id) => renewal(existing.terms, id),
      });
    },
    async create(terms, payload, blockWindow) {
      requireSellerKeys(options, terms);
      const existing = await compatible(options, terms);
      requireSellerWindow(blockWindow, options.blockWindow);
      if (
        existing &&
        payload !== undefined &&
        existing.blockWindow !== blockWindow
      )
        return sessionFail(SESSION_CODES.BINDING);
      const rpc = options.rpc ?? createBuyerObservationRpc(options.rpcUrl);
      await verifyPaymentNetwork(rpc, terms.network);
      const accounts = cachedAccountReads(signer, terms.mint);
      const facilitator = batchFacilitatorFor(signer, terms, accounts.signer);
      let verifiedOpening;
      // A new session, or an empty preparation taking its slot back, proves its opening first.
      if (!existing || (existing.empty && payload !== undefined)) {
        if (!payload) return sessionFail(SESSION_CODES.UNVERIFIED);
        verifiedOpening = await firstProof(facilitator, terms, payload);
      }
      const observer = batchSessionObserver({
        ...options,
        terms,
        unreadRefund: true,
      });
      return createBatchSeller({
        maxInFlight: existing ? existing.blockWindow : blockWindow,
        terms,
        paths: options.paths,
        authorizer: options.authorizer,
        now: options.now ?? Date.now,
        facilitator,
        observe: observer.settlement,
        observeOpening: observer.openingProven,
        channels: options.channels,
        openingNeverLanded: neverLandedOpenings(rpc, terms),
        openingFunds: openingFunds(terms),
        ...chainReads(observer, accounts),
        operationMs: options.operationMs,
        openingConfirmMs: options.openingConfirmMs,
        reclaimReleasedSlot: payload !== undefined,
        verifiedOpening,
      });
    },
  };
}
