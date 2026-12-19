// Proves non-creation at an expired finalized bank; it never signs, broadcasts or synthesizes a refund.
import {
  address,
  blockhash,
  getSignatureFromTransaction,
  getTransactionDecoder,
  isSignature,
  type createSolanaRpc,
} from '@solana/kit';
import {
  createUptoChannelHistory,
  UPTO_FINAL_COMMITMENT,
} from 'x402-upto-metered';

import { TIMEOUTS } from '@gyblos/config';
import {
  batchPoolChannelPaths,
  type BatchPoolPaths,
} from '@gyblos/config/home-payments';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { originalBatchOpening } from './batch-opening-original';
import {
  batchOpeningAbsent,
  openingDigest,
  openingMessage,
  unfundedOpening,
  type BatchOpeningAbsence,
  type BatchOpeningFailure,
} from './batch-opening-proof';
import type { BatchPoolEntry } from './batch-pool-types';
import { initialRecord } from './batch-session-common';
import { batchSessionObserver } from './batch-session-observer';
import { openBatchStore, type BatchStore } from './batch-session-store';
import type { BatchPaths } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import { observationSdk } from './buyer-observation-sdk';
import { createBuyerObservationRpc } from './buyer-observation-transport';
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
    release: (channelId: string) => Promise<boolean>;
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
    .then(async (channelId) => {
      if (channelId === undefined) return false;
      signal.throwIfAborted();
      return options.release(channelId);
    })
    .finally(() => flights.delete(paths.state));
  flights.set(paths.state, { proof, owner: signal });
  return proof;
}

async function proveAt(
  options: Parameters<typeof proveUnsentBatchOpening>[0],
  paths: BatchPaths,
  signal: AbortSignal,
): Promise<string | undefined> {
  const store = await openBatchStore(
    { terms: options.row.terms, paths, now: options.now },
    initialRecord(options.row.terms, options.now()),
    true,
  );
  let proven: boolean;
  try {
    proven =
      (await resolveAbsentBatchOpening(
        store,
        options.rpc ?? createBuyerObservationRpc(options.rpcUrl),
        signal,
      )) || (await refundedOpeningProof(store, options, paths, signal));
  } catch (error) {
    await store.dispose().catch(() => undefined);
    throw error;
  }
  const channelId = store.read().channelId;
  await store.dispose();
  return proven && typeof channelId === 'string' ? channelId : undefined;
}

async function refundedOpeningProof(
  store: BatchStore,
  options: Parameters<typeof proveUnsentBatchOpening>[0],
  paths: BatchPaths,
  signal: AbortSignal,
): Promise<boolean> {
  const record = store.read();
  if (
    !record.channelId ||
    record.cumulativeAtomic !== '0' ||
    Object.keys(record.requests).length > 0
  )
    return false;
  const observed = await batchSessionObserver({
    terms: record.terms,
    paths,
    rpcUrl: options.rpcUrl,
    rpc: options.rpc,
  }).settlement(record.channelId, signal);
  if (
    !observed ||
    observed.chargedAtomic !== '0' ||
    observed.refundedAtomic !== record.terms.depositAtomic
  )
    return false;
  await store.update((state) => {
    state.settlement = observed;
    state.state = SESSION_STATES.CLOSED;
  });
  return true;
}

export async function resolveAbsentBatchOpening(
  store: BatchStore,
  rpc: ReturnType<typeof createSolanaRpc>,
  external?: AbortSignal,
) {
  const record = store.read();
  if (batchOpeningAbsent(record)) return true;
  if (await finalizedOpeningFailure(store, rpc, external)) return true;
  if (!record.hints || !unfundedOpening(record)) return false;
  const signal = AbortSignal.any([
    AbortSignal.timeout(TIMEOUTS.rpc),
    ...(external ? [external] : []),
  ]);
  await beforeAbort(signal, () =>
    verifyPaymentNetwork(rpc, record.terms.network),
  );
  const history = openingHistory(rpc, signal);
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
  const valid = await beforeAbort(signal, () =>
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
      rpc,
      original.channelId,
      record.hints.slot,
      valid.context.slot,
      history,
      signal,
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
  external?: AbortSignal,
) {
  const record = store.read();
  if (!record.hints || !unfundedOpening(record)) return false;
  if (
    !record.opening &&
    !record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_TRANSACTION]
  )
    return false;
  const signal = AbortSignal.any([
    AbortSignal.timeout(TIMEOUTS.rpc),
    ...(external ? [external] : []),
  ]);
  const since = BigInt(record.hints.slot);
  const rows = await beforeAbort(signal, () =>
    rpc
      .getSignaturesForAddress(address(record.terms.buyer), {
        commitment: UPTO_FINAL_COMMITMENT,
        limit: FAILED_OPENING_SCAN_LIMIT,
      })
      .send({ abortSignal: signal }),
  ).catch(() => undefined);
  external?.throwIfAborted();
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
      row.slot < since ||
      row.err === null ||
      row.confirmationStatus !== UPTO_FINAL_COMMITMENT
    )
      continue;
    const found = await beforeAbort(signal, () =>
      rpc
        .getTransaction(row.signature, {
          encoding: 'base64',
          commitment: UPTO_FINAL_COMMITMENT,
          maxSupportedTransactionVersion: 0,
        })
        .send({ abortSignal: signal }),
    ).catch(() => undefined);
    external?.throwIfAborted();
    if (!found || !found.meta || !found.meta.err) continue;
    const decoded = getTransactionDecoder().decode(
      Buffer.from(found.transaction[0], 'base64'),
    );
    if (!Buffer.from(decoded.messageBytes).equals(Buffer.from(message)))
      continue;
    if (firstSignature(decoded) !== row.signature) continue;
    const original = await originalBatchOpening(record);
    const proof: BatchOpeningFailure = {
      channelId: original.channelId,
      messageDigest: openingDigest(message),
      signature: row.signature,
      slot: String(row.slot),
      reason: rentFailure(found.meta.err)
        ? BATCH_OPENING_FAILURE.FEE_PAYER_RENT
        : BATCH_OPENING_FAILURE.FAILED,
    };
    external?.throwIfAborted();
    await store.update((state) => {
      state.channelId = original.channelId;
      state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_ABSENT] =
        JSON.stringify(proof);
    });
    return true;
  }
  return false;
}
function firstSignature(
  transaction: Parameters<typeof getSignatureFromTransaction>[0],
) {
  try {
    return getSignatureFromTransaction(transaction);
  } catch {
    return undefined;
  }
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
  rpc: ReturnType<typeof createSolanaRpc>,
  channelId: string,
  openSlot: string,
  slot: bigint,
  history: ReturnType<typeof createUptoChannelHistory>,
  signal: AbortSignal,
) {
  const found = await beforeAbort(signal, () =>
    history.signatures(channelId, slot),
  );
  if (!found.complete) return sessionFail(SESSION_CODES.UNVERIFIED);
  // A successful unknown transaction is not evidence of absence, even if its receipt is unreadable.
  if (found.signatures.length) return false;
  const oldest = await beforeAbort(signal, () => history.oldestSlot());
  if (typeof oldest !== 'bigint' || oldest < 0n || oldest > BigInt(openSlot))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  const account = await beforeAbort(signal, () =>
    rpc
      .getAccountInfo(address(channelId), {
        encoding: 'base64',
        commitment: UPTO_FINAL_COMMITMENT,
        minContextSlot: slot,
      })
      .send({ abortSignal: signal }),
  );
  if (
    !account.context ||
    typeof account.context.slot !== 'bigint' ||
    account.context.slot < slot
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  if (account.value !== null) return false;
  return true;
}

function openingHistory(
  rpc: ReturnType<typeof createSolanaRpc>,
  signal: AbortSignal,
) {
  const base = observationSdk(rpc, signal);
  return createUptoChannelHistory({
    ...base,
    minimumLedgerSlot: () => ({
      send: () => retainedSlot(() => base.minimumLedgerSlot().send(), signal),
    }),
    getFirstAvailableBlock: () => ({
      send: () =>
        retainedSlot(() => base.getFirstAvailableBlock().send(), signal),
    }),
    getSignaturesForAddress: (account, config) => ({
      send: async () => {
        const rows = await beforeAbort(signal, () =>
          base.getSignaturesForAddress(account, config).send(),
        );
        if (!Array.isArray(rows) || rows.length > config.limit)
          return sessionFail(SESSION_CODES.UNVERIFIED);
        for (const row of rows)
          if (
            !row ||
            typeof row !== 'object' ||
            !Object.hasOwn(row, 'err') ||
            !isSignature(row.signature) ||
            (row.err !== null &&
              typeof row.err !== 'string' &&
              (typeof row.err !== 'object' ||
                !row.err ||
                Array.isArray(row.err)))
          )
            return sessionFail(SESSION_CODES.UNVERIFIED);
        return rows;
      },
    }),
  });
}

async function retainedSlot(read: () => Promise<bigint>, signal: AbortSignal) {
  const value = await beforeAbort(signal, read);
  if (typeof value !== 'bigint' || value < 0n)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return value;
}
