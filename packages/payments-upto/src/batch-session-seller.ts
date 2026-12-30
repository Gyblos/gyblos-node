// Stores buyer-authorized totals before acknowledging them; the autonomous worker owns final closure.
// No engine calls, automatic topups or prompt retries. Financial reservations outlive request signals.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import { controlInteger } from '@gyblos/protocol/control-validation';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionBill,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import type { SessionBlockSeller } from '@gyblos/protocol/session-blocks';

import { awaitsApproval } from './batch-approval-check';
import {
  acceptSellerBlock,
  checkpointSeller,
  releaseUnbilledSeller,
  reserveSuperseding,
  resumeSellerBlock,
} from './batch-block-seller';
import {
  requireSettlementResponse,
  requireVerifiedPayer,
} from './batch-sdk-diagnostics';
import {
  atomic,
  billFor,
  openingFor,
  requirementsFor,
  termsFor,
  voucherFor,
} from './batch-session-checks';
import {
  closeBatch,
  observeBatchSettlement,
  requireServable,
  sellerPolls,
} from './batch-session-close';
import {
  active,
  initialRecord,
  reserve,
  snapshot,
} from './batch-session-common';
import {
  confirmSentOpening,
  depositMayBeSent,
} from './batch-session-opening-confirm';
import {
  reserveReleasedSlot,
  withOpeningLease,
  type BatchOpening,
  type OpeningLease,
} from './batch-session-opening-release';
import { closeQuietBatch } from './batch-session-quiet';
import { openBatchStore, serial, type BatchStore } from './batch-session-store';
import { stopTopUp, topUpPort } from './batch-session-top-up';
import type {
  BatchSellerContext,
  BatchSellerOptions,
} from './batch-session-types';
import { waitBatch } from './batch-session-wait';

function checkSellerOptions(options: BatchSellerOptions) {
  controlInteger(options.idleMs ?? BATCH_SESSION_DEFAULTS.idleMs, 1);
  controlInteger(
    options.unusedIdleMs ?? BATCH_SESSION_DEFAULTS.unusedIdleMs,
    1,
  );
  controlInteger(options.pollMs ?? BATCH_SESSION_DEFAULTS.pollMs, 1);
  controlInteger(options.operationMs ?? BATCH_SESSION_DEFAULTS.operationMs, 1);
  controlInteger(
    options.openingConfirmMs ?? BATCH_SESSION_DEFAULTS.openingConfirmMs,
    0,
    BATCH_SESSION_DEFAULTS.maxOpeningConfirmMs,
  );
  atomic(
    options.minSettlementAtomic ?? BATCH_SESSION_DEFAULTS.minSettlementAtomic,
  );
}
export async function createBatchSeller(
  input: BatchSellerOptions,
): Promise<SessionBlockSeller> {
  const options = { ...input, terms: termsFor(input.terms), awaited: () => [] };
  if (options.authorizer.address !== options.terms.authorizer)
    sessionFail(SESSION_CODES.BINDING);
  checkSellerOptions(options);
  const requirements = await requirementsFor(options.terms);
  const store = await reserveReleasedSlot(
    await openBatchStore(options, initialRecord(options.terms, options.now())),
    options.reclaimReleasedSlot,
  );
  const exclusive = serial();
  const current = store.read();
  let facilitator;
  try {
    facilitator = await waitBatch(
      options.facilitator(
        store.pending,
        current.opening
          ? {
              channelId: current.channelId,
              config: current.opening.channelConfig,
            }
          : undefined,
      ),
      options.operationMs,
    );
  } catch (error) {
    await store.dispose();
    throw error;
  }
  const context: BatchSellerContext = {
    blockExecutions: new Set(),
    wholeExecutions: new Set(),
    options,
    store,
    requirements,
    facilitator,
    chainReadAt: options.now(),
    verifiedOpening: options.verifiedOpening,
  };
  const polls = sellerPolls(context, exclusive, () => {
    /* Durable state remains retryable; tick exposes the static failure to hosts. */
  });
  return {
    awaitsApproval: (approval, peer) => awaitsApproval(context, approval, peer),
    resumeBlock: (approval, peer) =>
      exclusive(() => resumeSellerBlock(context, approval, peer)),
    reserveBlocks: (request, peer) =>
      exclusive(() => reserveSeller(context, request, peer, true)),
    checkpoint: (intent) => exclusive(() => checkpointSeller(context, intent)),
    acceptBlock: (intent, voucher, peer) =>
      exclusive(() => acceptSellerBlock(context, intent, voucher, peer)),
    releaseBlocks: (requestId) =>
      exclusive(async () => {
        context.blockExecutions.delete(requestId);
      }),
    open: (payload) => exclusive(() => openSeller(context, payload)),
    reserve: (request, peer) =>
      exclusive(() => reserveSeller(context, request, peer)),
    finish: (requestId, chargedAtomic) =>
      exclusive(() => finishSeller(context, requestId, chargedAtomic)),
    releaseUnbilled: (requestId) =>
      exclusive(() => releaseUnbilledSeller(context, requestId)),
    accept: (bill, voucher, peer) =>
      exclusive(() => acceptSeller(context, bill, voucher, peer)),
    ...topUpPort(context),
    observeSettlement: () => exclusive(() => observeBatchSettlement(context)),
    close: () => exclusive(() => closeBatch(context)),
    closeQuiet: (starting) =>
      exclusive(() => closeQuietBatch(context, starting)),
    tick: polls.tick,
    snapshot: () => snapshot(store),
    async dispose() {
      await Promise.all([polls.stop(), stopTopUp(context)]);
      await exclusive(store.dispose);
    },
  };
}
// SDK deposit verification reads/validates authority; it does not submit or simulate a payment.
async function verifyFirstOpening(
  context: BatchSellerContext,
  opening: BatchOpening,
) {
  const { options, facilitator, requirements } = context;
  const verified = await waitBatch(
    facilitator.verify(
      { x402Version: 2, accepted: requirements, payload: opening },
      requirements,
    ),
    options.operationMs,
  );
  requireVerifiedPayer(verified, options.terms.buyer);
}
async function verifyOpenedVoucher(
  context: BatchSellerContext,
  opening: Pick<BatchOpening, 'channelConfig' | 'voucher'>,
) {
  const { options, facilitator, requirements } = context;
  const verdict = await waitBatch(
    facilitator.verify(
      {
        x402Version: 2,
        accepted: requirements,
        payload: {
          type: 'voucher',
          channelConfig: opening.channelConfig,
          voucher: opening.voucher,
        },
      },
      requirements,
    ),
    options.operationMs,
  );
  requireVerifiedPayer(verdict, options.terms.buyer);
}
async function openSeller(context: BatchSellerContext, payload: string) {
  const { options, store } = context;
  const verified = context.verifiedOpening;
  context.verifiedOpening = undefined;
  if (options.now() >= options.terms.expiresAt)
    sessionFail(SESSION_CODES.CLOSED);
  if (Buffer.byteLength(payload) > BATCH_SESSION_DEFAULTS.stateBytes)
    sessionFail(SESSION_CODES.LIMIT);
  const opening = openingFor(JSON.parse(payload), options.terms);
  const state = store.read();
  if (state.opening && canonicalJson(state.opening) !== canonicalJson(opening))
    sessionFail(SESSION_CODES.BINDING);
  if (
    state.state === SESSION_STATES.CLOSED ||
    state.state === SESSION_STATES.CLOSING
  )
    sessionFail(SESSION_CODES.CLOSED);
  if (state.state === SESSION_STATES.OPEN) return snapshot(store);
  if (
    !state.opening &&
    (!verified || canonicalJson(verified) !== canonicalJson(opening))
  )
    await verifyFirstOpening(context, opening);
  return withOpeningLease(
    store,
    opening,
    (lease) => sendOpening(context, opening, lease),
    options.channels,
  );
}
async function sendOpening(
  context: BatchSellerContext,
  opening: BatchOpening,
  lease: OpeningLease,
) {
  const { options, store, facilitator, requirements } = context;
  // waitBatch stops waiting but cannot cancel the SDK: a settlement still running may yet send the deposit.
  // The opening is forgotten only when the chain never showed the channel, no settlement for the session
  // is still running and this one, if started, has finished.
  const observe = () =>
    options.observeOpening(
      structuredClone(opening),
      structuredClone(options.terms),
    );
  const funds =
    options.openingFunds &&
    waitBatch(options.openingFunds(lease.ended), options.operationMs);
  void funds?.catch(() => undefined);
  try {
    const observed = lease.depositProven(
      await waitBatch(observe(), options.operationMs),
    );
    if (observed) await verifyOpenedVoucher(context, opening);
    else {
      await funds;
      const settlement = lease.settle(
        facilitator.settle(
          { x402Version: 2, accepted: requirements, payload: opening },
          requirements,
        ),
      );
      requireSettlementResponse(
        await waitBatch(settlement, options.operationMs),
        requirements.network,
      );
      lease.depositProven(true);
    }
  } catch (error) {
    if (lease.depositProven()) throw error;
    // A deposit already sent may land after the SDK stopped looking: observe it before giving up. A
    // failed first observation lands here too; the wait only runs if a deposit may have been sent.
    const confirmed = await confirmSentOpening(store, opening, {
      observe,
      operationMs: options.operationMs,
      confirmMs: options.openingConfirmMs,
    });
    if (!confirmed) {
      const mayBeSent = depositMayBeSent(store, opening);
      await lease.release(error);
      if (
        mayBeSent &&
        error instanceof PaymentSessionError &&
        error.code === SESSION_CODES.FEE_PAYER_RENT
      )
        sessionFail(SESSION_CODES.UNAVAILABLE);
      throw error;
    }
    lease.depositProven(true);
    await verifyOpenedVoucher(context, opening);
  }
  context.ownsChannel = true;
  await store.update((state) => {
    state.state = SESSION_STATES.OPEN;
    state.lastActivity = options.now();
  });
  return snapshot(store);
}
async function finishSeller(
  context: BatchSellerContext,
  requestId: string,
  chargedAtomic: string,
): Promise<SessionBill> {
  context.wholeExecutions.delete(requestId);
  const amount = atomic(chargedAtomic);
  let bill: SessionBill | undefined;
  await context.store.update((state) => {
    active(state, context.options.now());
    const request = state.requests[requestId];
    if (state.blocks?.[requestId]) return sessionFail(SESSION_CODES.BINDING);
    if (!request || request.bill || request.accepted)
      sessionFail(SESSION_CODES.BINDING);
    if (BigInt(amount) > BigInt(request.maxAtomic))
      sessionFail(SESSION_CODES.LIMIT);
    bill = {
      requestId,
      requestDigest: request.requestDigest,
      maxAtomic: request.maxAtomic,
      chargedAtomic: amount,
      cumulativeAtomic: String(BigInt(state.cumulativeAtomic) + BigInt(amount)),
    };
    request.bill = bill;
    state.lastActivity = context.options.now();
  });
  if (!bill) return sessionFail(SESSION_CODES.UNAVAILABLE);
  return bill;
}
async function acceptSeller(
  context: BatchSellerContext,
  inputBill: SessionBill,
  inputVoucher: Parameters<SessionSeller['accept']>[1],
  peer: string,
) {
  const { options, store, facilitator, requirements } = context;
  if (peer !== options.terms.buyerNodeId) sessionFail(SESSION_CODES.BINDING);
  const bill = billFor(inputBill);
  const voucher = voucherFor(inputVoucher);
  const state = store.read();
  active(state, options.now());
  const request = state.requests[bill.requestId];
  if (state.blocks?.[bill.requestId]) return sessionFail(SESSION_CODES.BINDING);
  if (
    !request?.bill ||
    canonicalJson(request.bill) !== canonicalJson(bill) ||
    voucher.channelId !== state.channelId ||
    voucher.maxClaimableAmount !== bill.cumulativeAtomic
  )
    sessionFail(SESSION_CODES.BINDING);
  if (request.accepted) return;
  if (
    BigInt(bill.cumulativeAtomic) !==
    BigInt(state.cumulativeAtomic) + BigInt(bill.chargedAtomic)
  )
    sessionFail(SESSION_CODES.BINDING);
  const verdict = await waitBatch(
    facilitator.verify(
      {
        x402Version: 2,
        accepted: { ...requirements, amount: bill.chargedAtomic },
        payload: {
          type: 'voucher',
          channelConfig: state.opening!.channelConfig,
          voucher,
        },
      },
      { ...requirements, amount: bill.chargedAtomic },
    ),
    options.operationMs,
  );
  requireVerifiedPayer(verdict, options.terms.buyer);
  await store.update((state) => {
    state.voucher = voucher;
    state.cumulativeAtomic = bill.cumulativeAtomic;
    state.requests[bill.requestId]!.accepted = true;
    state.lastActivity = options.now();
  });
}

async function reserveSeller(
  context: BatchSellerContext,
  request: Parameters<SessionSeller['reserve']>[0],
  peer: string,
  blocks = false,
) {
  const { options, store } = context;
  if (peer !== options.terms.buyerNodeId) sessionFail(SESSION_CODES.BINDING);
  const state = store.read();
  active(state, options.now());
  if (!state.opening || !state.voucher) sessionFail(SESSION_CODES.UNAVAILABLE);
  await requireServable(context);
  await verifyOpenedVoucher(context, {
    channelConfig: state.opening.channelConfig,
    voucher: state.voucher,
  });
  await reserveSuperseding(context, request, blocks);
}
