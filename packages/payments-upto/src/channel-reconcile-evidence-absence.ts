// Proves non-creation at an expired finalized bank; it never signs, broadcasts or synthesizes a refund.
import {
  address,
  blockhash,
  isSignature,
  type createSolanaRpc,
} from '@solana/kit';
import {
  hasUptoTransactionStatus,
  UPTO_FINAL_COMMITMENT,
} from 'x402-upto-metered';

import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import {
  batchOpeningAbsent,
  openingClaimed,
  openingDigest,
  openingMessage,
  unfundedOpening,
  type BatchOpeningAbsence,
  type BatchOpeningFailure,
} from './batch-opening-proof';
import type { BatchPoolEntry } from './batch-pool-types';
import { initialRecord, recordLandedOpening } from './batch-session-common';
import { openBatchStore, type BatchStore } from './batch-session-store';
import type { BatchPaths } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import { createBuyerObservationRpc } from './buyer-observation-transport';
import { batchSessionObserver } from './channel-reconcile-evidence-observer';
import { originalBatchOpening } from './channel-reconcile-evidence-original';
import {
  evidenceReader,
  type EvidenceReader,
} from './channel-reconcile-evidence-reader';
import { refundedOpeningProof } from './channel-reconcile-evidence-refund';
import {
  BATCH_BUYER_CHECKPOINTS,
  BATCH_OPENING_FAILURE,
  FAILED_OPENING_SCAN_LIMIT,
} from './constants';
import { verifyPaymentNetwork } from './seller-network';

export type UnsentOpeningFlights = Map<
  string,
  { proof: Promise<boolean>; owner: AbortSignal }
>;
export function proveUnsentBatchOpening(
  options: {
    pool: BatchPoolPaths;
    row: BatchPoolEntry;
    now: () => number;
    rpcUrl: string;
    rpc?: ReturnType<typeof createSolanaRpc>;
    flights: UnsentOpeningFlights;
    reportRefundFailure?: () => void;
    release: (channelId: string, landed: boolean) => Promise<boolean>;
  },
  signal: AbortSignal,
): Promise<boolean> {
  const { pool, row, flights } = options;
  const paths = row.legacy
    ? pool.legacy
    : batchPoolChannelPaths(pool, row.terms.sellerNodeId);
  const running = flights.get(paths.state);
  if (running)
    return running.proof.catch((error: unknown) => {
      if (!running.owner.aborted || signal.aborted) throw error;
      return proveUnsentBatchOpening(options, signal);
    });
  const proof = proveAt(options, paths, signal)
    .then(async (proof) => {
      if (proof === undefined) return false;
      signal.throwIfAborted();
      return options.release(proof.channelId, proof.landed);
    })
    .finally(() => flights.delete(paths.state));
  flights.set(paths.state, { proof, owner: signal });
  return proof;
}

async function proveAt(
  options: Parameters<typeof proveUnsentBatchOpening>[0],
  paths: BatchPaths,
  signal: AbortSignal,
): Promise<{ channelId: string; landed: boolean } | undefined> {
  const store = await openBatchStore(
    { terms: options.row.terms, paths, now: options.now },
    initialRecord(options.row.terms, options.now()),
    true,
  );
  let proven: boolean;
  let landed = false;
  try {
    if (
      await resolveAbsentBatchOpening(
        store,
        options.rpc ?? createBuyerObservationRpc(options.rpcUrl),
        signal,
      )
    )
      proven = true;
    else {
      landed = await landedOpening(store, options, paths, signal);
      proven = landed
        ? options.row.requestId !== null
        : await refundedOpeningProof(store, options, paths, signal);
    }
  } catch (error) {
    await store.dispose().catch(() => undefined);
    throw error;
  }
  const channelId = store.read().channelId;
  await store.dispose();
  return proven && typeof channelId === 'string'
    ? { channelId, landed }
    : undefined;
}

async function landedOpening(
  store: BatchStore,
  options: Parameters<typeof proveUnsentBatchOpening>[0],
  paths: BatchPaths,
  signal: AbortSignal,
) {
  const record = store.read();
  if (!record.opening || !openingClaimed(record) || !unfundedOpening(record))
    return false;
  const { rpc, rpcUrl, row } = options;
  const landed = await batchSessionObserver({
    terms: record.terms,
    paths,
    rpcUrl,
    rpc,
  })
    .opening(record.opening, signal)
    .catch(() => false);
  signal.throwIfAborted();
  if (landed && row.requestId === null && !row.uncertain)
    await recordLandedOpening(store);
  return landed;
}

export async function resolveAbsentBatchOpening(
  store: BatchStore,
  rpc: ReturnType<typeof createSolanaRpc>,
  external?: AbortSignal,
) {
  const record = store.read();
  if (batchOpeningAbsent(record)) return true;
  if (!record.hints || !unfundedOpening(record)) return false;
  const reader = evidenceReader(rpc, external);
  const { signal, history } = reader;
  await verifyPaymentNetwork(reader.sdk, record.terms.network, signal);
  if (await finalizedOpeningFailure(store, rpc, reader)) return true;
  const tip = await beforeAbort(signal, () => history.tip());
  if (
    typeof tip.slot !== 'bigint' ||
    typeof tip.height !== 'bigint' ||
    tip.slot < BigInt(record.hints.slot) ||
    tip.height < 0n
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (tip.height <= BigInt(record.hints.lastValidBlockHeight)) return false;
  const original = await originalBatchOpening(record);
  const valid = await reader.read(() =>
    rpc
      .isBlockhashValid(blockhash(record.hints!.blockhash), {
        commitment: UPTO_FINAL_COMMITMENT,
        minContextSlot: tip.slot,
      })
      .send({ abortSignal: signal }),
  );
  if (
    !valid.context ||
    typeof valid.context.slot !== 'bigint' ||
    valid.context.slot < tip.slot ||
    typeof valid.value !== 'boolean'
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (valid.value) return false;
  if (
    !(await absentAtBank(
      original.channelId,
      record.hints.slot,
      valid.context.slot,
      reader,
    ))
  )
    return false;
  const proof: BatchOpeningAbsence = {
    channelId: original.channelId,
    messageDigest: openingDigest(original.message),
    blockhash: record.hints.blockhash,
    openSlot: record.hints.slot,
    lastValidBlockHeight: record.hints.lastValidBlockHeight,
    checkedSlot: String(valid.context.slot),
    blockHeight: String(tip.height),
  };
  signal.throwIfAborted();
  await store.update((state) => {
    state.channelId = original.channelId;
    state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_ABSENT] =
      JSON.stringify(proof);
  });
  signal.throwIfAborted();
  return true;
}

async function finalizedOpeningFailure(
  store: BatchStore,
  rpc: ReturnType<typeof createSolanaRpc>,
  reader: EvidenceReader,
) {
  const record = store.read();
  if (!record.hints || !unfundedOpening(record)) return false;
  if (
    !record.opening &&
    !record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_TRANSACTION]
  )
    return false;
  const { signal } = reader;
  const since = BigInt(record.hints.slot);
  const rows = await reader
    .read(() =>
      rpc
        .getSignaturesForAddress(address(record.terms.buyer), {
          commitment: UPTO_FINAL_COMMITMENT,
          limit: FAILED_OPENING_SCAN_LIMIT,
        })
        .send({ abortSignal: signal }),
    )
    .catch(() => undefined);
  signal.throwIfAborted();
  if (!rows) return false;
  const oldest = rows.at(-1);
  if (
    rows.length >= FAILED_OPENING_SCAN_LIMIT &&
    (!oldest || oldest.slot >= since)
  )
    return false;
  const message = openingMessage(record);
  for (const row of rows) {
    if (
      !hasUptoTransactionStatus(row) ||
      typeof row.signature !== 'string' ||
      !isSignature(row.signature) ||
      row.slot < since ||
      row.err === null ||
      row.confirmationStatus !== UPTO_FINAL_COMMITMENT
    )
      continue;
    const requested = row.signature;
    const meta = await reader
      .opening(requested, message, row)
      .catch(() => undefined);
    signal.throwIfAborted();
    if (!meta) continue;
    const original = await originalBatchOpening(record);
    const proof: BatchOpeningFailure = {
      channelId: original.channelId,
      messageDigest: openingDigest(message),
      signature: requested,
      slot: String(row.slot),
      reason: rentFailure(meta.err)
        ? BATCH_OPENING_FAILURE.FEE_PAYER_RENT
        : BATCH_OPENING_FAILURE.FAILED,
    };
    signal.throwIfAborted();
    await store.update((state) => {
      state.channelId = original.channelId;
      state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_ABSENT] =
        JSON.stringify(proof);
    });
    return true;
  }
  return false;
}
function rentFailure(error: unknown) {
  if (typeof error !== 'object' || error === null) return false;
  if (!Object.hasOwn(error, 'InsufficientFundsForRent')) return false;
  const detail: unknown = Reflect.get(error, 'InsufficientFundsForRent');
  if (typeof detail !== 'object' || detail === null) return false;
  const index: unknown = Reflect.get(detail, 'account_index');
  return index === 0 || index === 0n;
}

async function absentAtBank(
  channelId: string,
  openSlot: string,
  slot: bigint,
  reader: EvidenceReader,
) {
  const { signal, history } = reader;
  const found = await beforeAbort(signal, () =>
    history.signatures(channelId, slot),
  );
  if (!found.complete) return sessionFail(SESSION_CODES.UNVERIFIED);
  // A successful unknown transaction is not evidence of absence, even if its receipt is unreadable.
  if (found.signatures.length) return false;
  const oldest = await beforeAbort(signal, () => history.oldestSlot());
  if (typeof oldest !== 'bigint' || oldest < 0n || oldest > BigInt(openSlot))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  const account = await reader.account(channelId, slot);
  if (
    !account.context ||
    typeof account.context.slot !== 'bigint' ||
    account.context.slot < slot
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (account.value !== null) return false;
  return true;
}
