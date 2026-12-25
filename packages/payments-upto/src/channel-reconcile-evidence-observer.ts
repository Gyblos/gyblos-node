// Independently proves finalized batch opening/settlement from bounded RPC history, never peer claims.
import { address, signature, type createSolanaRpc } from '@solana/kit';
import {
  discoverChannelsByRentPayer,
  type BatchDepositPayload,
} from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT, uptoDistributionHash } from 'x402-upto-metered';

import { canonicalJson } from '@gyblos/protocol';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { openingMessage } from './batch-opening-proof';
import { readBatchScanCheckpoint, saveBatchScan } from './batch-session-scan';
import type {
  BatchPaths,
  BatchRecord,
  OpeningHints,
} from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import { createBuyerObservationRpc } from './buyer-observation-transport';
import {
  accountCloses,
  accountState,
  closedWithoutHistory,
  landedOrTooLong,
} from './channel-reconcile-evidence-account';
import { evidenceReader } from './channel-reconcile-evidence-reader';
import {
  openingCache,
  openingProofKey,
  reusedStatus,
  unchangedStatus,
  verifiedOpeningRecord,
} from './channel-reconcile-evidence-reuse';
import {
  checkClosedSettlement,
  receiptQuery,
  rememberClosed,
  settlementProof,
  settlesTerms,
} from './channel-reconcile-settlement';
import { BATCH_CHANNEL_STATUS, BUYER_OBSERVATION } from './constants';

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
  openings: ReturnType<typeof openingCache>;
  provenSettlement?: string;
  advanced?: string;
}

export async function context(state: ObserverState, external?: AbortSignal) {
  const { options, rpc, terms } = state;
  const reader = evidenceReader(rpc, external, BUYER_OBSERVATION.maxScanMs);
  const { signal, history } = reader;
  const record = await verifiedOpeningRecord(state, signal, reader.sdk);
  const tip = await beforeAbort(signal, () => history.tip());
  const proof = state.openings(options, record);
  const checkpoint = await readBatchScanCheckpoint(
    options.paths,
    terms,
    record.channelId,
  );
  const validateCheckpoint = async () => {
    if (!checkpoint) return undefined;
    proof.invalidate();
    state.provenOpening = undefined;
    if (
      await reader.opening(
        signature(checkpoint.openingTransaction),
        openingMessage(record),
        { err: null },
      )
    ) {
      proof.verified(checkpoint.openingTransaction);
      return checkpoint.scannedThrough;
    }
    return undefined;
  };
  let scanCursor: string | undefined;
  let scannedThrough: string | undefined;
  let unlisted = false;
  const scan = async () => {
    scanCursor = await validateCheckpoint();
    const found = await beforeAbort(signal, () =>
      history.signatures(record.channelId, tip.slot, scanCursor),
    );
    if (!found.complete) {
      unlisted = true;
      return sessionFail(SESSION_CODES.UNVERIFIED);
    }
    scannedThrough = found.newest ?? scanCursor;
    return found.signatures;
  };
  let scanned: ReturnType<typeof scan> | undefined;
  const signatures = () => (scanned ??= scan());
  return {
    signal,
    reader,
    record,
    tip,
    signatures,
    overflowed: () => unlisted || reader.exhausted(),
    scannedThrough: () => scannedThrough,
    scanAdvanced: () => scannedThrough !== scanCursor,
    proof,
  };
}
export async function originalLanded(
  state: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
  cached = false,
) {
  const key = openingProofKey(current.record);
  if (cached && state.provenOpening === key) return true;
  const transactions = await current.signatures();
  if (current.proof.fresh()) {
    if (!cached) state.provenOpening = key;
    return true;
  }
  const expected = openingMessage(current.record);
  const hint = current.proof.listed(transactions);
  current.proof.invalidate();
  for (const transaction of hint ? [hint] : transactions) {
    if (
      await current.reader.opening(signature(transaction), expected, {
        err: null,
      })
    ) {
      if (!cached) state.provenOpening = key;
      current.proof.verified(transaction);
      return true;
    }
  }
  return false;
}
export async function channel(
  observer: ObserverState,
  current: Pick<Awaited<ReturnType<typeof context>>, 'reader' | 'record'> & {
    tip?: Awaited<ReturnType<typeof context>>['tip'];
  },
) {
  const { terms } = observer;
  const { value } = await current.reader.account(
    current.record.channelId,
    current.tip?.slot,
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
    state.deposit < BigInt(terms.depositAtomic) ||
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
  const { terms } = state;
  const channelId = current.record.channelId;
  const { receipts } = current.reader;
  let paidOut = false;
  let examined: string | undefined;
  for (const transaction of await current.signatures()) {
    const found = await beforeAbort(current.signal, () =>
      receipts.transfer(receiptQuery(current.record, transaction)),
    ).catch(async (error: unknown) => {
      if (current.overflowed())
        await saveBatchScan(state.options.paths, current, examined);
      throw error;
    });
    const settled = found.settled;
    if (!settled) {
      paidOut ||= found.decreased;
      if (!paidOut) examined = transaction;
      continue;
    }
    if (paidOut || !settlesTerms(settled, terms)) {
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
  current.signal.throwIfAborted();
  if (!paidOut && current.scanAdvanced())
    await saveBatchScan(state.options.paths, current, current.scannedThrough());
  return undefined;
}
export function readSettlement(
  state: ObserverState,
  options: { forWrite: true; renewal?: true } | { forWrite: false },
) {
  const read = async (
    current: Awaited<ReturnType<typeof context>>,
    channelId: string,
  ) => {
    const transactions = await current.signatures();
    if (channelId !== current.record.channelId)
      return sessionFail(SESSION_CODES.BINDING);
    const historicalOpening =
      !options.forWrite && current.proof.listed(transactions);
    if (!historicalOpening && !(await originalLanded(state, current)))
      return undefined;
    const found = await settlement(state, current);
    if (!found || !options.forWrite) return found;
    const proof = await settlementProof(current, found);
    if (
      current.overflowed() &&
      (await accountCloses(state, current, channel, proof))
    )
      rememberClosed(current, proof);
    return proof;
  };
  return async (channelId: string, signal?: AbortSignal) => {
    const current = await context(state, signal);
    const proof = await read(current, channelId).catch((error: unknown) => {
      if (
        !options.forWrite ||
        !current.overflowed() ||
        channelId !== current.record.channelId
      )
        throw error;
      return closedWithoutHistory(state, current, channel).catch(() => {
        throw error;
      });
    });
    if (proof && options.forWrite && options.renewal)
      checkClosedSettlement(proof, current.record);
    return proof;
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
export function observerState(
  options: BatchObserverOptions,
  openings = openingCache(),
): ObserverState {
  const { rpcUrl, rpc, generationChannelId } = options;
  const { paymentRoot, directory, state, lock, scan } = options.paths;
  const terms = structuredClone(options.terms);
  return {
    openings,
    options: {
      paths: { paymentRoot, directory, state, lock, scan },
      rpcUrl,
      rpc,
      generationChannelId,
      terms,
    },
    rpc: rpc ?? createBuyerObservationRpc(rpcUrl),
    terms,
  };
}
export function batchSessionObserver(options: BatchObserverOptions) {
  const state = observerState(options);
  return {
    reused: (id: string) => reusedStatus(state, id),
    unchanged: (id: string, signal: AbortSignal) =>
      unchangedStatus(state, id, signal, channel),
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
      if (channelId !== current.record.channelId)
        return sessionFail(SESSION_CODES.UNVERIFIED);
      if (!(await landedOrTooLong(current, originalLanded(state, current))))
        return sessionFail(SESSION_CODES.UNVERIFIED);
      const found = await accountState(state, current, channel);
      if (!found) return sessionFail(SESSION_CODES.UNVERIFIED);
      return found.status;
    },
    async opening(opening: BatchDepositPayload, signal?: AbortSignal) {
      const current = await context(state, signal);
      if (canonicalJson(current.record.opening) !== canonicalJson(opening))
        return sessionFail(SESSION_CODES.BINDING);
      const found = await accountState(state, current, channel);
      if (!found) return false;
      if (found.status !== UPTO_CHANNEL_ACCOUNT.statuses.OPEN)
        return sessionFail(SESSION_CODES.UNVERIFIED);
      return landedOrTooLong(current, originalLanded(state, current));
    },
    async chainStatus(channelId: string, signal?: AbortSignal) {
      const current = await context(state, signal);
      if (channelId !== current.record.channelId)
        return sessionFail(SESSION_CODES.BINDING);
      const found = await channel(state, current);
      if (!found) return undefined;
      const { status, deposit } = found;
      const { slot, height } = current.tip;
      return { status, deposit, slot, height };
    },
    settlement: readSettlement(state, { forWrite: true }),
  };
}
