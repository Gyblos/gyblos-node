// Independently proves finalized batch opening/settlement from bounded RPC history, never peer claims.
import {
  address,
  getTransactionDecoder,
  signature,
  type createSolanaRpc,
} from '@solana/kit';
import {
  discoverChannelsByRentPayer,
  type BatchDepositPayload,
} from '@x402/svm';
import {
  createUptoChannelHistory,
  createUptoReceiptReader,
  hasUptoTransactionStatus,
  UPTO_CHANNEL_ACCOUNT,
  UPTO_FINAL_COMMITMENT,
  uptoDistributionHash,
} from 'x402-upto-metered';

import { TIMEOUTS } from '@gyblos/config';
import { canonicalJson } from '@gyblos/protocol';
import {
  paymentSplits,
  settlementShares,
} from '@gyblos/protocol/payment-binding';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import {
  readBatchScanCheckpoint,
  writeBatchScanCheckpoint,
} from './batch-session-scan';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import { observationSdk } from './buyer-observation-sdk';
import { createBuyerObservationRpc } from './buyer-observation-transport';
import {
  openingProofKey,
  reusedStatus,
  verifiedOpeningRecord,
} from './channel-reconcile-evidence-reuse';
import { settlementProof } from './channel-reconcile-settlement';
import { BATCH_CHANNEL_STATUS } from './constants';

export interface BatchObserverOptions {
  terms: PaymentSessionTerms;
  paths: BatchPaths;
  generationChannelId?: string;
  rpcUrl: string;
  rpc?: ReturnType<typeof createSolanaRpc>;
}
export interface ObserverState {
  options: BatchObserverOptions;
  rpc: NonNullable<BatchObserverOptions['rpc']>;
  terms: PaymentSessionTerms;
  provenOpening?: string;
  provenOpeningTransaction?: string;
  provenOpeningEvidence?: string;
  provenSettlement?: string;
  advanced?: string;
}

function expectedOpening(record: BatchRecord) {
  return getTransactionDecoder().decode(
    Buffer.from(record.opening!.deposit.transaction, 'base64'),
  ).messageBytes;
}
async function openingTransactionMatches(
  rpc: ObserverState['rpc'],
  transaction: string,
  expected: ReturnType<typeof expectedOpening>,
  signal: AbortSignal,
) {
  const found = await beforeAbort(signal, () =>
    rpc
      .getTransaction(signature(transaction), {
        encoding: 'base64',
        commitment: UPTO_FINAL_COMMITMENT,
        maxSupportedTransactionVersion: 0,
      })
      .send({ abortSignal: signal }),
  );
  if (!found || !hasUptoTransactionStatus(found.meta, { err: null }))
    return false;
  const decoded = getTransactionDecoder().decode(
    Buffer.from(found.transaction[0], 'base64'),
  );
  return Buffer.from(decoded.messageBytes).equals(Buffer.from(expected));
}
export async function context(state: ObserverState, external?: AbortSignal) {
  const { options, rpc, terms } = state;
  const signal = AbortSignal.any([
    AbortSignal.timeout(TIMEOUTS.rpc),
    ...(external ? [external] : []),
  ]);
  const record = await verifiedOpeningRecord(state, signal);
  const history = createUptoChannelHistory(observationSdk(rpc, signal));
  const tip = await beforeAbort(signal, () => history.tip());
  const key = openingProofKey(record);
  let checkpoint = await readBatchScanCheckpoint(
    options.paths,
    terms,
    record.channelId,
  );
  let checkpointOpening = false;
  const validateCheckpoint = async () => {
    if (!checkpoint) return false;
    if (checkpointOpening) return true;
    if (
      await openingTransactionMatches(
        rpc,
        checkpoint.openingTransaction,
        expectedOpening(record),
        signal,
      )
    ) {
      checkpointOpening = true;
      state.provenOpeningEvidence = key;
      state.provenOpeningTransaction = checkpoint.openingTransaction;
      return true;
    }
    checkpoint = undefined;
    return false;
  };
  let scanCursor: string | undefined;
  let scannedThrough = checkpoint?.scannedThrough;
  const scan = async () => {
    scanCursor =
      checkpoint && (await validateCheckpoint())
        ? checkpoint.scannedThrough
        : undefined;
    const found = await beforeAbort(signal, () =>
      history.signatures(record.channelId, tip.slot, scanCursor),
    );
    if (!found.complete) return sessionFail(SESSION_CODES.UNVERIFIED);
    scannedThrough = found.newest ?? scannedThrough;
    return found.signatures;
  };
  let scanned: ReturnType<typeof scan> | undefined;
  const signatures = () => (scanned ??= scan());
  return {
    signal,
    record,
    tip,
    signatures,
    scannedThrough: () => scannedThrough,
    scanAdvanced: () => scannedThrough !== scanCursor,
    checkpointOpening: () => checkpointOpening,
  };
}
export async function originalLanded(
  state: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
  cached = false,
) {
  const { rpc } = state;
  const key = openingProofKey(current.record);
  if (cached && state.provenOpening === key) return true;
  const transactions = await current.signatures();
  if (current.checkpointOpening()) {
    if (!cached) state.provenOpening = key;
    return true;
  }
  const expected = expectedOpening(current.record);
  for (const transaction of transactions) {
    if (
      await openingTransactionMatches(
        rpc,
        transaction,
        expected,
        current.signal,
      )
    ) {
      if (!cached) state.provenOpening = key;
      state.provenOpeningEvidence = key;
      state.provenOpeningTransaction = transaction;
      return true;
    }
  }
  return false;
}
export async function channel(
  observer: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
) {
  const { rpc, terms } = observer;
  const { value } = await beforeAbort(current.signal, () =>
    rpc
      .getAccountInfo(address(current.record.channelId), {
        encoding: 'base64',
        commitment: UPTO_FINAL_COMMITMENT,
        minContextSlot: current.tip.slot,
      })
      .send({ abortSignal: current.signal }),
  );
  if (!value) return undefined;
  const data: [string, 'base64'] = [value.data[0], 'base64'];
  const [found] = await discoverChannelsByRentPayer(
    {
      getProgramAccounts: async () => [
        {
          pubkey: address(current.record.channelId),
          account: { owner: value.owner, data },
        },
      ],
    },
    terms.network,
    terms.feePayer,
  );
  const state = found?.channel;
  const opening = current.record.opening!;
  if (
    !state ||
    found.channelId !== current.record.channelId ||
    state.payer !== terms.buyer ||
    state.payee !== terms.feePayer ||
    state.authorizedSigner !== terms.buyer ||
    state.mint !== terms.mint ||
    state.rentPayer !== terms.feePayer ||
    String(state.deposit) !== terms.depositAtomic ||
    String(state.salt) !== opening.channelConfig.salt ||
    state.openSlot !== BigInt(opening.channelConfig.openSlot) ||
    state.gracePeriod !== terms.withdrawDelaySeconds ||
    !Buffer.from(state.distributionHash).equals(
      Buffer.from(uptoDistributionHash(paymentSplits(terms))),
    )
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return state;
}
export async function settlement(
  state: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
): Promise<SessionSettlement | undefined> {
  const { rpc, terms } = state;
  const channelId = current.record.channelId;
  const receipts = createUptoReceiptReader(
    observationSdk(rpc, current.signal),
    UPTO_FINAL_COMMITMENT,
  );
  for (const transaction of await current.signatures()) {
    const found = await beforeAbort(current.signal, () =>
      receipts.transfer({
        transaction,
        channelId,
        mint: terms.mint,
        maxAtomic: terms.depositAtomic,
        payer: terms.buyer,
        payTo: terms.payTo,
        treasury: terms.treasury,
        expectedSuccess: true,
      }),
    );
    const settled = found.settled;
    if (!settled) continue;
    const shares = settlementShares(
      settled.chargedAtomic,
      terms.protocolFeeBps,
    );
    if (
      BigInt(settled.chargedAtomic) + BigInt(settled.refundedAtomic) !==
        BigInt(terms.depositAtomic) ||
      settled.sellerAtomic !== shares.sellerAtomic ||
      settled.feeAtomic !== shares.feeAtomic
    ) {
      state.advanced = openingProofKey(current.record);
      return sessionFail(SESSION_CODES.UNVERIFIED);
    }
    state.provenSettlement = openingProofKey(current.record);
    return {
      channelId,
      chargedAtomic: settled.chargedAtomic,
      refundedAtomic: settled.refundedAtomic,
      transaction,
    };
  }
  const scannedThrough = current.scannedThrough();
  if (
    scannedThrough &&
    current.scanAdvanced() &&
    state.provenOpeningEvidence === openingProofKey(current.record) &&
    state.provenOpeningTransaction
  )
    await writeBatchScanCheckpoint(state.options.paths, terms, channelId, {
      scannedThrough,
      openingTransaction: state.provenOpeningTransaction,
    });
  return undefined;
}
function readSettlement(state: ObserverState, forWrite: boolean) {
  return async (channelId: string, signal?: AbortSignal) => {
    const current = await context(state, signal);
    await current.signatures();
    if (channelId !== current.record.channelId)
      return sessionFail(SESSION_CODES.BINDING);
    if (!(await originalLanded(state, current))) return undefined;
    const found = await settlement(state, current);
    return found && forWrite ? settlementProof(state, current, found) : found;
  };
}
function openSettlement(
  state: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
  key: string,
) {
  return settlement(state, current).catch((error: unknown) => {
    if (
      state.advanced !== key ||
      !(error instanceof PaymentSessionError) ||
      error.code !== SESSION_CODES.UNVERIFIED
    )
      throw error;
    return undefined;
  });
}
export function observerState(options: BatchObserverOptions): ObserverState {
  return {
    options,
    rpc: options.rpc ?? createBuyerObservationRpc(options.rpcUrl),
    terms: structuredClone(options.terms),
  };
}
export function batchSessionObserver(options: BatchObserverOptions) {
  const state = observerState(options);
  return {
    reused: (id: string) => reusedStatus(state, id),
    async status(channelId: string, signal: AbortSignal) {
      const current = await context(state, signal);
      if (channelId !== current.record.channelId)
        return sessionFail(SESSION_CODES.UNVERIFIED);
      const key = openingProofKey(current.record);
      if (state.provenSettlement === key) return SESSION_STATES.CLOSED;
      const found = await channel(state, current);
      if (found?.status === UPTO_CHANNEL_ACCOUNT.statuses.OPEN) {
        const cold = state.provenOpening !== key;
        if (!(await originalLanded(state, current, true)))
          return sessionFail(SESSION_CODES.UNVERIFIED);
        if (String(found.settlement.settled) !== '0') state.advanced = key;
        if (
          (cold || state.advanced === key) &&
          (await openSettlement(state, current, key))
        )
          return SESSION_STATES.CLOSED;
        if (state.provenSettlement === key) return SESSION_STATES.CLOSED;
        if (cold) state.provenOpening = key;
        if (state.advanced !== key) return SESSION_STATES.OPEN;
        return BATCH_CHANNEL_STATUS.ADVANCED;
      }
      if (found) state.advanced = key;
      if (
        (await originalLanded(state, current)) &&
        (await settlement(state, current))
      )
        return SESSION_STATES.CLOSED;
      return sessionFail(SESSION_CODES.UNVERIFIED);
    },
    async bound(channelId: string, signal?: AbortSignal) {
      const current = await context(state, signal);
      await current.signatures();
      if (
        channelId !== current.record.channelId ||
        !(await originalLanded(state, current))
      )
        return sessionFail(SESSION_CODES.UNVERIFIED);
      const found = await channel(state, current);
      if (!found) return sessionFail(SESSION_CODES.UNVERIFIED);
      return found.status;
    },
    async opening(opening: BatchDepositPayload, signal?: AbortSignal) {
      const current = await context(state, signal);
      await current.signatures();
      if (canonicalJson(current.record.opening) !== canonicalJson(opening))
        return sessionFail(SESSION_CODES.BINDING);
      const found = await channel(state, current);
      if (!found) return false;
      if (found.status !== UPTO_CHANNEL_ACCOUNT.statuses.OPEN)
        return sessionFail(SESSION_CODES.UNVERIFIED);
      return originalLanded(state, current);
    },
    async closing(channelId: string) {
      const current = await context(state);
      await current.signatures();
      if (channelId !== current.record.channelId)
        return sessionFail(SESSION_CODES.BINDING);
      return (
        (await channel(state, current))?.status ===
        UPTO_CHANNEL_ACCOUNT.statuses.CLOSING
      );
    },
    settlement: readSettlement(state, true),
    historicalSettlement: readSettlement(state, false),
  };
}
