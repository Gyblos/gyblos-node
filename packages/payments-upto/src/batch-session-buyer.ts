// Builds one durable zero-charge deposit, then signs cumulative vouchers only after usage approval.
import { randomBytes } from 'node:crypto';

import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SellerProof,
  type SessionBuyer,
} from '@gyblos/protocol/payment-session';
import type { SessionBlockBuyer } from '@gyblos/protocol/session-blocks';

import {
  acknowledgeBuyerBlock,
  approveBuyerBlock,
  recoverBuyerBlock,
} from './batch-block-buyer';
import { buildBuyerOpening } from './batch-opening-build';
import {
  batchOpeningAbsent,
  refusedOpeningMark,
  unsentOpenings,
} from './batch-opening-proof';
import { batchOpeningSigner } from './batch-opening-signer';
import { atomic, billFor, termsFor } from './batch-session-checks';
import {
  acceptRequest,
  active,
  initialRecord,
  recordClosing,
  recordLandedOpening,
  recordOwnerClose,
  reserve,
  snapshot,
} from './batch-session-common';
import { confirmedDeposit } from './batch-session-deposit';
import { workCheckpoints } from './batch-session-history';
import { releaseRequest } from './batch-session-released-requests';
import { openBatchStore, serial, type BatchStore } from './batch-session-store';
import { buyerTopUp } from './batch-session-top-up-buyer';
import type { BatchBuyerOptions } from './batch-session-types';
import { acceptClosedSettlement } from './channel-reconcile-settlement';
import {
  BATCH_BLOCK_STATE,
  BATCH_BUYER_CHECKPOINTS,
  BATCH_RENEWAL_STATE,
} from './constants';

export async function createBatchBuyer(
  input: BatchBuyerOptions,
): Promise<SessionBlockBuyer> {
  const options = { ...input, terms: termsFor(input.terms) };
  if (options.payer.address !== options.terms.buyer)
    sessionFail(SESSION_CODES.BINDING);
  const store = await openBatchStore(
    options,
    initialRecord(options.terms, options.now()),
  );
  const exclusive = serial();
  return {
    releaseDeclined: (channel, request, counted) =>
      exclusive(() => releaseDeclined(store, channel, request, counted)),
    releaseAbandoned: (confirm) =>
      exclusive(() => releaseAbandoned(store, confirm)),
    openingRecovery: openingRecovery(options, store, exclusive),
    usesBlocks: () => store.read().blocks !== undefined,
    pendingBlockRequest: () => pendingBlockRequest(store),
    beginBlocks: (request, questionDigest) =>
      exclusive(() =>
        reserve(store, request, options.now(), true, questionDigest),
      ),
    approveBlock: (intent, verified, check) =>
      exclusive(() =>
        approveBuyerBlock(options, store, intent, verified, check),
      ),
    acknowledgeBlock: (intent) =>
      exclusive(() => acknowledgeBuyerBlock(options, store, intent)),
    recoverBlockApproval: () =>
      exclusive(() => recoverBuyerBlock(options, store)),
    open: (check, blocks) =>
      exclusive(() => openBuyer(options, store, check, false, blocks)),
    begin: (request) => exclusive(() => reserve(store, request, options.now())),
    approve: (inputBill, verifiedAtomic) =>
      exclusive(() => approveBuyer(options, store, inputBill, verifiedAtomic)),
    acknowledge: (requestId) =>
      exclusive(() =>
        store.update((state) => {
          const request = state.requests[requestId];
          if (
            !request?.bill ||
            state.voucher?.maxClaimableAmount !== request.bill.cumulativeAtomic
          )
            sessionFail(SESSION_CODES.BINDING);
          acceptRequest(state, request);
        }),
      ),
    reconcile: (observe) =>
      exclusive(async () => {
        const current = store.read();
        if (current.settlement) return current.settlement;
        const observed = await observe(current.channelId);
        if (!observed) return undefined;
        return acceptClosedSettlement(store, observed, false);
      }),
    closing: () => exclusive(() => recordClosing(store)),
    closedByOwner: () => exclusive(() => recordOwnerClose(store)),
    recoverApproval: () => exclusive(() => recoverApproval(options, store)),
    depositAtomic: () => confirmedDeposit(store.read()),
    topUp: buyerTopUp(options, store, exclusive),
    snapshot: () => snapshot(store),
    dispose: () =>
      exclusive(async () => {
        unsentOpenings.delete(store.read().channelId);
        await store.dispose();
      }),
  };
}

function openingRecovery(
  options: BatchBuyerOptions,
  store: BatchStore,
  exclusive: ReturnType<typeof serial>,
): SessionBuyer['openingRecovery'] {
  const status = options.openingStatus;
  if (!status) return undefined;
  return {
    pending: () => {
      const { channelId, pending } = store.read();
      return (
        !unsentOpenings.has(channelId) &&
        !!pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT]
      );
    },
    claim: () =>
      exclusive(async () => {
        if (unsentOpenings.delete(store.read().channelId)) return true;
        if (store.read().pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT])
          return false;
        await store.update((record) => {
          record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] =
            record.channelId;
        });
        return true;
      }),
    refused: () =>
      exclusive(() =>
        store.update((record) => {
          record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] =
            refusedOpeningMark(record.channelId);
        }),
      ),
    landed: () => exclusive(() => recordLandedOpening(store)),
    status: (signal: AbortSignal) => exclusive(() => status(store, signal)),
  };
}

export async function openBuyer(
  options: BatchBuyerOptions,
  store: BatchStore,
  check?: () => void,
  recovering = false,
  blocks = false,
) {
  const beforeSign = () => {
    check?.();
    if (options.now() >= options.terms.expiresAt)
      return sessionFail(SESSION_CODES.CLOSED);
  };
  if (!recovering) beforeSign();
  const current = store.read();
  if (!recovering && options.now() >= options.terms.expiresAt)
    sessionFail(SESSION_CODES.CLOSED);
  if (
    current.state === SESSION_STATES.CLOSED ||
    current.state === SESSION_STATES.CLOSING
  )
    sessionFail(SESSION_CODES.CLOSED);
  if (batchOpeningAbsent(current)) return sessionFail(SESSION_CODES.CLOSED);
  if (current.opening) return JSON.stringify(current.opening);
  if (!current.hints) {
    if (recovering) return sessionFail(SESSION_CODES.UNVERIFIED);
    const hints = await options.hints();
    const salt = String(
      randomBytes(BATCH_SESSION_DEFAULTS.saltBytes).readBigUInt64LE(),
    );
    await store.update((state) => {
      state.hints = hints;
      state.salt = salt;
    });
  }
  const prepared = store.read();
  const hints = prepared.hints;
  if (!hints) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const built = await buildBuyerOpening(
    prepared,
    batchOpeningSigner(options.payer, store, beforeSign, recovering),
  );
  const marked = !recovering && options.openingStatus !== undefined;
  await store.update((state) => {
    if (blocks && Object.keys(state.requests).length !== 0)
      sessionFail(SESSION_CODES.BINDING);
    state.channelId = built.channelId;
    state.opening = built.payload;
    state.voucher = built.payload.voucher ?? null;
    state.state = SESSION_STATES.OPEN;
    if (blocks) {
      if (state.version !== BATCH_RENEWAL_STATE.version)
        state.version = BATCH_BLOCK_STATE.version;
      state.blocks ??= {};
    }
    delete state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_TRANSACTION];
    delete state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_VOUCHER];
    if (marked)
      state.pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT] = built.channelId;
  });
  if (marked) unsentOpenings.add(built.channelId);
  return JSON.stringify(built.payload);
}

async function approveBuyer(
  options: BatchBuyerOptions,
  store: BatchStore,
  inputBill: Parameters<SessionBuyer['approve']>[0],
  verifiedAtomic: string,
) {
  const bill = billFor(inputBill);
  const current = store.read();
  if (current.blocks?.[bill.requestId])
    return sessionFail(SESSION_CODES.BINDING);
  active(current, options.now());
  const request = current.requests[bill.requestId];
  if (
    !request ||
    request.requestDigest !== bill.requestDigest ||
    request.maxAtomic !== bill.maxAtomic ||
    bill.chargedAtomic !== atomic(verifiedAtomic)
  )
    sessionFail(SESSION_CODES.UNVERIFIED);
  if (request.bill && canonicalJson(request.bill) !== canonicalJson(bill))
    sessionFail(SESSION_CODES.BINDING);
  if (
    request.bill &&
    canonicalJson(request.bill) === canonicalJson(bill) &&
    current.voucher?.maxClaimableAmount === bill.cumulativeAtomic
  )
    return current.voucher;
  if (request.accepted) {
    if (
      canonicalJson(request.bill) !== canonicalJson(bill) ||
      !current.voucher ||
      current.voucher.maxClaimableAmount !== bill.cumulativeAtomic
    )
      sessionFail(SESSION_CODES.BINDING);
    return current.voucher;
  }
  if (
    BigInt(bill.cumulativeAtomic) !==
      BigInt(current.cumulativeAtomic) + BigInt(verifiedAtomic) ||
    BigInt(bill.cumulativeAtomic) > BigInt(confirmedDeposit(current))
  )
    sessionFail(SESSION_CODES.LIMIT);
  // The exact intended total is durable before its signature can escape this process.
  await store.update((state) => {
    state.requests[bill.requestId]!.bill = bill;
  });
  const voucher = await signBatchVoucher(options.payer, {
    channelId: current.channelId,
    maxClaimableAmount: BigInt(bill.cumulativeAtomic),
    expiresAt: PAYMENT_SESSION.voucherExpiry,
  });
  await store.update((state) => {
    state.voucher = voucher;
    state.cumulativeAtomic = bill.cumulativeAtomic;
    state.lastActivity = options.now();
  });
  return voucher;
}

async function recoverApproval(options: BatchBuyerOptions, store: BatchStore) {
  const current = store.read();
  const pending = Object.values(current.requests).find(
    (request) => !request.accepted && request.bill !== null,
  );
  if (!pending?.bill) return undefined;
  const bill = pending.bill;
  const voucher =
    current.voucher?.maxClaimableAmount === bill.cumulativeAtomic
      ? current.voucher
      : await signBatchVoucher(options.payer, {
          channelId: current.channelId,
          maxClaimableAmount: BigInt(bill.cumulativeAtomic),
          expiresAt: PAYMENT_SESSION.voucherExpiry,
        });
  await store.update((state) => {
    state.voucher = voucher;
    state.cumulativeAtomic = bill.cumulativeAtomic;
  });
  return { bill, voucher };
}

function releaseDeclined(
  store: BatchStore,
  channelId: string,
  request: Parameters<SessionBuyer['begin']>[0],
  counted: boolean,
) {
  return store.update((state) => {
    const entry = state.requests[request.requestId];
    const block = state.blocks?.[request.requestId];
    if (
      state.channelId !== channelId ||
      state.state !== SESSION_STATES.OPEN ||
      !entry ||
      entry.requestDigest !== request.requestDigest ||
      entry.maxAtomic !== request.maxAtomic ||
      entry.accepted ||
      entry.bill ||
      block?.pending ||
      block?.accepted ||
      (block && block.baseAtomic !== state.cumulativeAtomic) ||
      workCheckpoints(state).length
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    state.pending[BATCH_BUYER_CHECKPOINTS.DECLINED_REQUEST] = request.requestId;
    if (counted) return releaseRequest(state, entry);
    delete state.requests[request.requestId];
    if (state.blocks) delete state.blocks[request.requestId];
  });
}

async function releaseAbandoned(
  store: BatchStore,
  confirm: (proof: SellerProof) => Promise<boolean>,
) {
  const state = store.read();
  const abandoned = Object.values(state.requests).find(
    (request) =>
      !request.accepted &&
      !request.bill &&
      !state.blocks?.[request.requestId]?.pending &&
      !state.blocks?.[request.requestId]?.accepted,
  );
  if (!abandoned || state.state !== SESSION_STATES.OPEN) return false;
  if (
    !(await confirm({
      channelId: state.channelId,
      requestId: abandoned.requestId,
      cumulativeAtomic: state.cumulativeAtomic,
    }))
  )
    return false;
  const { requestId, requestDigest, maxAtomic } = abandoned;
  return releaseDeclined(
    store,
    state.channelId,
    { requestId, requestDigest, maxAtomic },
    true,
  ).then(
    () => true,
    () => false,
  );
}

function pendingBlockRequest(store: BatchStore) {
  const state = store.read();
  const request = Object.values(state.requests).find(
    (row) => !row.accepted && state.blocks?.[row.requestId],
  );
  return request
    ? {
        requestId: request.requestId,
        requestDigest: request.requestDigest,
        maxAtomic: request.maxAtomic,
      }
    : undefined;
}
