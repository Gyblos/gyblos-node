import { blockhash } from '@solana/kit';
import { buildBatchTopUpPayload } from '@x402/svm/batch-settlement/client';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { PAYMENT_TRANSACTION_PRICING } from '@gyblos/config/payment-fees';
import {
  SESSION_CODES,
  sessionFail,
  type SessionBuyerTopUp,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { requirementsFor } from './batch-session-checks';
import { active } from './batch-session-common';
import { confirmedDeposit, topUpsOf } from './batch-session-deposit';
import type { BatchStore, serial } from './batch-session-store';
import type {
  BatchBuyerOptions,
  BatchHint,
  BatchRecord,
} from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

const {
  minDepositAtomic,
  maxDepositAtomic,
  maxChannelDepositAtomic,
  maxChannelTopUps,
  maxRequests,
  topUpMs,
} = BATCH_SESSION_DEFAULTS;

const REPEATED_CHARGE = '1';

function requireRechargeable(record: BatchRecord, now: number) {
  active(record, now + topUpMs);
  const { WITHDRAWAL, WITHDRAWAL_INTENT, CLOSE_SETTLED } =
    BATCH_BUYER_CHECKPOINTS;
  if (
    record.closing ||
    record.settlement ||
    [WITHDRAWAL, WITHDRAWAL_INTENT, CLOSE_SETTLED].some((key) =>
      Object.hasOwn(record.pending, key),
    )
  )
    return sessionFail(SESSION_CODES.CLOSED);
  const { sent, inFlight } = topUpsOf(record);
  if (inFlight) return sessionFail(SESSION_CODES.BUSY);
  if (
    record.cumulativeAtomic === '0' ||
    sent >= maxChannelTopUps ||
    Object.keys(record.requests).length >= maxRequests
  )
    return sessionFail(SESSION_CODES.LIMIT);
}

function requireAmount(record: BatchRecord, amountAtomic: string) {
  const amount = BigInt(amountAtomic);
  const total = BigInt(confirmedDeposit(record)) + amount;
  if (
    amount < BigInt(minDepositAtomic) ||
    total - BigInt(record.cumulativeAtomic) > BigInt(maxDepositAtomic) ||
    total > BigInt(maxChannelDepositAtomic)
  )
    return sessionFail(SESSION_CODES.LIMIT);
}

async function signTopUp(
  { payer, terms }: BatchBuyerOptions,
  { opening, cumulativeAtomic, ...record }: BatchRecord,
  hints: BatchHint,
  amountAtomic: string,
) {
  if (!opening) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const { deposit } = await buildBatchTopUpPayload({
    signer: payer,
    channel: {
      channelConfig: opening.channelConfig,
      chargedCumulativeAmount: String(
        BigInt(cumulativeAtomic) - BigInt(REPEATED_CHARGE),
      ),
      deposit: confirmedDeposit(record),
    },
    requirements: {
      ...(await requirementsFor(terms)),
      amount: REPEATED_CHARGE,
    },
    depositAmount: amountAtomic,
    blockhash: {
      blockhash: blockhash(hints.blockhash),
      lastValidBlockHeight: BigInt(hints.lastValidBlockHeight),
    },
    computeUnitPriceMicroLamports:
      PAYMENT_TRANSACTION_PRICING.computeUnitPriceMicroLamports,
    transactionVersions: [PAYMENT_TRANSACTION_PRICING.transactionVersion],
  });
  return deposit.transaction;
}

async function recordTopUp(
  options: BatchBuyerOptions,
  store: BatchStore,
  hints: BatchHint,
  amountAtomic: string,
): Promise<SessionTopUp> {
  const record = store.read();
  requireRechargeable(record, options.now());
  requireAmount(record, amountAtomic);
  const transaction = await signTopUp(options, record, hints, amountAtomic);
  const { depositedAtomic, sent } = topUpsOf(record);
  await store.update((state) => {
    state.topUps = {
      depositedAtomic,
      sent: sent + 1,
      sentAt: options.now(),
      inFlight: {
        amountAtomic,
        transaction,
        lastValidBlockHeight: hints.lastValidBlockHeight,
      },
    };
  });
  return pendingTopUp(store.read()) ?? sessionFail(SESSION_CODES.UNAVAILABLE);
}

function pendingTopUp(record: BatchRecord): SessionTopUp | undefined {
  const { inFlight, depositedAtomic } = topUpsOf(record);
  if (!inFlight || record.settlement) return undefined;
  return {
    channelId: record.channelId,
    depositAtomic: depositedAtomic,
    amountAtomic: inFlight.amountAtomic,
    transaction: inFlight.transaction,
  };
}

async function settleTopUp(
  store: BatchStore,
  read: NonNullable<BatchBuyerOptions['chainDeposit']>,
  exclusive: ReturnType<typeof serial>,
  signal: AbortSignal,
) {
  const { channelId, ...record } = store.read();
  const { inFlight, depositedAtomic } = topUpsOf(record);
  if (!inFlight) return true;
  const found = await read(channelId, signal);
  if (!found?.open) return false;
  const total = String(BigInt(depositedAtomic) + BigInt(inFlight.amountAtomic));
  const landed = found.depositAtomic === total;
  const expired =
    found.depositAtomic === depositedAtomic &&
    found.blockHeight > BigInt(inFlight.lastValidBlockHeight);
  if (!landed && !expired) return false;
  await exclusive(() =>
    store.update((state) => {
      const { inFlight: current, ...topUps } = topUpsOf(state);
      if (current?.transaction !== inFlight.transaction) return;
      state.topUps = landed ? { ...topUps, depositedAtomic: total } : topUps;
    }),
  );
  return true;
}

export function buyerTopUp(
  options: BatchBuyerOptions,
  store: BatchStore,
  exclusive: ReturnType<typeof serial>,
): SessionBuyerTopUp | undefined {
  const read = options.chainDeposit;
  if (!read) return undefined;
  return {
    pending: () => pendingTopUp(store.read()),
    settle: (signal) => settleTopUp(store, read, exclusive, signal),
    async prepare(signal) {
      const record = store.read();
      requireRechargeable(record, options.now());
      const hints = await options.hints();
      const found = await read(record.channelId, signal);
      if (!found?.open || found.depositAtomic !== confirmedDeposit(record))
        return sessionFail(SESSION_CODES.UNVERIFIED);
      return (amountAtomic) =>
        exclusive(async () => {
          signal.throwIfAborted();
          return recordTopUp(options, store, hints, amountAtomic);
        });
    },
  };
}
