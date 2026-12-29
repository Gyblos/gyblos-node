// Independently proves finalized batch opening/settlement from bounded RPC history, never peer claims.
import { signature, type createSolanaRpc } from '@solana/kit';
import type { BatchDepositPayload } from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT, uptoDistributionHash } from 'x402-upto-metered';

import { canonicalJson } from '@gyblos/protocol';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { openingMessage } from './batch-opening-proof';
import { sentDeposits, unusedOpening } from './batch-session-opening-release';
import {
  readBatchScanCheckpoint,
  restartMissingSearch,
  writeBatchScanCheckpoint,
} from './batch-session-scan';
import type { BatchPaths, BatchRecord } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import { createBuyerObservationRpc } from './buyer-observation-transport';
import { channelIn, graceEndsAt } from './channel-account';
import { evidenceReader } from './channel-reconcile-evidence-reader';
import { settlement } from './channel-reconcile-evidence-release';
import {
  holdsFunds,
  openingProofKey,
  reusedStatus,
  unchangedStatus,
  verifiedOpeningRecord,
} from './channel-reconcile-evidence-reuse';
import { settlementProof } from './channel-reconcile-settlement';
import {
  BATCH_CHANNEL_STATUS,
  BUYER_OBSERVATION,
  OPENING_EVIDENCE,
  type OpeningEvidence,
} from './constants';

export interface BatchObserverOptions {
  terms: PaymentSessionTerms;
  paths: BatchPaths;
  generationChannelId?: string;
  rpcUrl: string;
  rpc?: ReturnType<typeof createSolanaRpc>;
  unreadRefund?: boolean;
}
export interface ObserverState {
  options: BatchObserverOptions;
  rpc: NonNullable<BatchObserverOptions['rpc']>;
  terms: PaymentSessionTerms;
  provenOpening?: string;
  provenSettlement?: string;
  advanced?: string;
}

export async function context(state: ObserverState, external?: AbortSignal) {
  const { options, rpc, terms } = state;
  const reader = evidenceReader(rpc, external);
  const { signal, history } = reader;
  const { record, tip } = await verifiedOpeningRecord(state, reader);
  let provenBy: string | undefined;
  const proof = {
    fresh: () => provenBy,
    verified(transaction: string) {
      provenBy = transaction;
    },
  };
  const checkpoint = await readBatchScanCheckpoint(
    options.paths,
    terms,
    record.channelId,
  );
  const validateCheckpoint = async () => {
    if (!checkpoint) return undefined;
    state.provenOpening = undefined;
    const scannedThrough = checkpoint.scannedThrough ?? undefined;
    if (!checkpoint.openingTransaction) return scannedThrough;
    if (
      await reader.opening(
        signature(checkpoint.openingTransaction),
        openingMessage(record),
        { err: null },
      )
    ) {
      proof.verified(checkpoint.openingTransaction);
      return scannedThrough;
    }
    return undefined;
  };
  let scanCursor: string | undefined;
  let listed = false;
  const scan = async () => {
    scanCursor = await validateCheckpoint();
    const found = await beforeAbort(signal, () =>
      history.signatures(record.channelId, tip.slot, scanCursor),
    );
    listed = found.complete;
    return found.signatures;
  };
  let scanned: ReturnType<typeof scan> | undefined;
  const signatures = () => (scanned ??= scan());
  return {
    signal,
    reader,
    record,
    tip,
    checkpoint,
    signatures,
    scanCursor: () => scanCursor,
    listed: () => listed,
    proof,
  };
}
export async function originalLanded(
  state: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
  cached = false,
): Promise<OpeningEvidence> {
  const key = openingProofKey(current.record);
  if (cached && state.provenOpening === key) return OPENING_EVIDENCE.PROVEN;
  const transactions = await current.signatures();
  if (current.proof.fresh()) {
    if (!cached) state.provenOpening = key;
    return OPENING_EVIDENCE.PROVEN;
  }
  const expected = openingMessage(current.record);
  const candidates = transactions.slice(0, BUYER_OBSERVATION.maxOpeningReads);
  const proves = async (transaction: string) => {
    if (
      !(await current.reader.opening(signature(transaction), expected, {
        err: null,
      }))
    )
      return false;
    if (!cached) state.provenOpening = key;
    current.proof.verified(transaction);
    if (!current.checkpoint)
      await writeBatchScanCheckpoint(
        state.options.paths,
        state.terms,
        current.record.channelId,
        { scannedThrough: transaction, openingTransaction: transaction },
      );
    return true;
  };
  const sent = sentDeposits(current.record);
  let unread: { error: unknown } | undefined;
  for (const transaction of candidates)
    try {
      if (await proves(transaction)) return OPENING_EVIDENCE.PROVEN;
    } catch (error) {
      if (sent.length === 0) throw error;
      unread ??= { error };
    }
  for (const transaction of sent)
    if (await proves(transaction)) return OPENING_EVIDENCE.PROVEN;
  if (unread) throw unread.error;
  const everything =
    current.listed() &&
    !current.scanCursor() &&
    candidates.length === transactions.length;
  return everything ? OPENING_EVIDENCE.ABSENT : OPENING_EVIDENCE.UNKNOWN;
}
export async function channel(
  observer: ObserverState,
  current: Pick<Awaited<ReturnType<typeof context>>, 'reader' | 'record'> & {
    tip?: Awaited<ReturnType<typeof context>>['tip'];
  },
  provesAbsence = true,
) {
  const { terms } = observer;
  const { context: bank, value } = await current.reader.account(
    current.record.channelId,
    current.tip?.slot,
  );
  if (!value)
    return provesAbsence && current.tip && bank.slot < current.tip.slot
      ? sessionFail(SESSION_CODES.UNVERIFIED)
      : undefined;
  const state = await channelIn(value, current.record.channelId, terms);
  const opening = current.record.opening!;
  if (
    !state ||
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
  if (holdsFunds(state.status) && bank.slot >= (current.tip?.slot ?? 0n))
    await restartMissingSearch(
      observer.options.paths,
      terms,
      current.record.channelId,
      bank.slot,
    );
  return state;
}
async function settlementOf(
  state: ObserverState,
  current: Awaited<ReturnType<typeof context>>,
  account: Awaited<ReturnType<typeof channel>>,
) {
  const evidence = () => originalLanded(state, current);
  const found = await settlement(
    state,
    current,
    account,
    async () => (await evidence()) === OPENING_EVIDENCE.PROVEN,
  );
  const foreign =
    found &&
    unusedOpening(current.record) &&
    (await evidence().catch(() => OPENING_EVIDENCE.UNKNOWN)) ===
      OPENING_EVIDENCE.ABSENT;
  if (!found || foreign) return undefined;
  state.provenSettlement = openingProofKey(current.record);
  return found;
}
export function readSettlement(state: ObserverState) {
  return async (channelId: string, signal?: AbortSignal) => {
    const current = await context(state, signal);
    if (channelId !== current.record.channelId)
      return sessionFail(SESSION_CODES.BINDING);
    const found = await settlementOf(
      state,
      current,
      await channel(state, current),
    );
    if (!found || (found.unread && !state.options.unreadRefund))
      return undefined;
    return settlementProof(current, found.settlement);
  };
}
export function observerState(options: BatchObserverOptions): ObserverState {
  const { rpcUrl, rpc, generationChannelId, unreadRefund } = options;
  const { paymentRoot, directory, state, lock, scan } = options.paths;
  const terms = structuredClone(options.terms);
  return {
    options: {
      paths: { paymentRoot, directory, state, lock, scan },
      rpcUrl,
      rpc,
      generationChannelId,
      unreadRefund,
      terms,
    },
    rpc: rpc ?? createBuyerObservationRpc(rpcUrl),
    terms,
  };
}
async function landed(
  state: ObserverState,
  opening: BatchDepositPayload,
  { signal, anyStatus }: { signal?: AbortSignal; anyStatus?: boolean },
): Promise<OpeningEvidence> {
  const current = await context(state, signal);
  if (canonicalJson(current.record.opening) !== canonicalJson(opening))
    return sessionFail(SESSION_CODES.BINDING);
  current.signatures().catch(() => {});
  const found = await channel(state, current, false);
  if (!found) return OPENING_EVIDENCE.ABSENT;
  if (!anyStatus && found.status !== UPTO_CHANNEL_ACCOUNT.statuses.OPEN)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return originalLanded(state, current);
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
        const opening = await originalLanded(state, current, true);
        if (opening === OPENING_EVIDENCE.ABSENT)
          return sessionFail(SESSION_CODES.UNVERIFIED);
        if (String(found.settlement.settled) !== '0') state.advanced = key;
        if (cold) state.provenOpening = key;
        if (state.advanced !== key) return SESSION_STATES.OPEN;
        return BATCH_CHANNEL_STATUS.ADVANCED;
      }
      if (found) state.advanced = key;
      return (await settlementOf(state, current, found))
        ? SESSION_STATES.CLOSED
        : sessionFail(SESSION_CODES.UNVERIFIED);
    },
    async bound(channelId: string, external?: AbortSignal) {
      const current = await context(state, external);
      if (channelId !== current.record.channelId)
        return sessionFail(SESSION_CODES.UNVERIFIED);
      const status = (await channel(state, current))?.status;
      if (!holdsFunds(status)) return status;
      const opening = await originalLanded(state, current).catch(() => {
        external?.throwIfAborted();
        return OPENING_EVIDENCE.UNKNOWN;
      });
      if (opening === OPENING_EVIDENCE.ABSENT)
        return sessionFail(SESSION_CODES.UNVERIFIED);
      return status;
    },
    opening: async (opening: BatchDepositPayload, signal?: AbortSignal) =>
      (await landed(state, opening, { signal })) !== OPENING_EVIDENCE.ABSENT,
    openingProven: async (
      opening: BatchDepositPayload,
      _terms: Readonly<PaymentSessionTerms>,
      anyStatus?: boolean,
    ) =>
      (await landed(state, opening, { anyStatus })) === OPENING_EVIDENCE.PROVEN,
    async chainStatus(channelId: string, signal?: AbortSignal) {
      const current = await context(state, signal);
      if (channelId !== current.record.channelId)
        return sessionFail(SESSION_CODES.BINDING);
      const found = await channel(state, current);
      if (!found) return undefined;
      const { status, deposit } = found;
      const { slot, height } = current.tip;
      return {
        status,
        settled: found.settlement.settled,
        deposit,
        slot,
        height,
        ...(status === UPTO_CHANNEL_ACCOUNT.statuses.CLOSING && {
          graceEnds: graceEndsAt(found),
        }),
      };
    },
    settlement: readSettlement(state),
  };
}
