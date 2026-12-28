import { setTimeout as sleep } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { requireSettlementResponse } from './batch-sdk-diagnostics';
import { atomic } from './batch-session-checks';
import { active } from './batch-session-common';
import { confirmedDeposit, topUpsOf } from './batch-session-deposit';
import { depositAttempts } from './batch-session-opening-release';
import type { BatchRecord, BatchSellerContext } from './batch-session-types';
import { waitBatch } from './batch-session-wait';
import { BATCH_TOP_UP_PENDING } from './constants';
import { assertFeeWire } from './fee-payer';

const {
  minDepositAtomic,
  maxDepositAtomic,
  maxChannelDepositAtomic,
  maxChannelTopUps,
  topUpExpiryMs,
  openingConfirmPollMs,
} = BATCH_SESSION_DEFAULTS;

function requireAllowed(record: BatchRecord, amount: bigint, total: bigint) {
  const spent = BigInt(record.cumulativeAtomic);
  if (
    spent === 0n ||
    amount < BigInt(minDepositAtomic) ||
    total - spent > BigInt(maxDepositAtomic) ||
    total > BigInt(maxChannelDepositAtomic)
  )
    sessionFail(SESSION_CODES.LIMIT);
}

function requireFeeWire(transaction: string, feePayer: string) {
  try {
    assertFeeWire(transaction, feePayer);
  } catch {
    sessionFail(SESSION_CODES.UNVERIFIED);
  }
}

function sendTopUp(
  { facilitator, requirements }: BatchSellerContext,
  { opening, voucher }: BatchRecord,
  { amountAtomic, transaction }: SessionTopUp,
) {
  if (!facilitator.topUp || !opening || !voucher)
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  return facilitator.topUp(
    {
      x402Version: 2,
      accepted: requirements,
      payload: {
        type: 'deposit',
        channelConfig: opening.channelConfig,
        deposit: { amount: amountAtomic, transaction },
        voucher,
      },
    },
    requirements,
  );
}

const isTopUpOf = (key: string, transaction: string) =>
  key.startsWith(BATCH_TOP_UP_PENDING) && key.split(':').includes(transaction);

function forgetTopUps({ pending }: BatchRecord) {
  for (const [key, signature] of Object.entries(pending)) {
    if (!key.startsWith(BATCH_TOP_UP_PENDING)) continue;
    delete pending[key];
    for (const wire of Object.keys(pending))
      if (wire.includes(signature)) delete pending[wire];
  }
}

async function forgetFinished(
  { store }: BatchSellerContext,
  transaction: string,
  total: string,
) {
  const forget = (state: BatchRecord) => {
    if (confirmedDeposit(state) === total) forgetTopUps(state);
    const live = Object.values(state.pending);
    for (const key of depositAttempts(state.pending, transaction))
      if (!live.some((signature) => key.split(':').includes(signature)))
        delete state.pending[key];
    return Object.keys(state.pending).length;
  };
  const state = store.read();
  if (Object.keys(state.pending).length !== forget(state))
    await store
      .update((current) => void forget(current))
      .catch(() => undefined);
}

export const topUpInDoubt = (record: BatchRecord, now: number) =>
  now < topUpsOf(record).sentAt + topUpExpiryMs &&
  Object.keys(record.pending).some((key) =>
    key.startsWith(BATCH_TOP_UP_PENDING),
  );

function admitTopUp(
  { store, options }: BatchSellerContext,
  transaction: string,
) {
  return store.update((state) => {
    const now = options.now();
    active(state, now);
    const pending = Object.keys(state.pending);
    if (pending.some((key) => isTopUpOf(key, transaction))) return;
    const { depositedAtomic, sent } = topUpsOf(state);
    if (topUpInDoubt(state, now)) sessionFail(SESSION_CODES.BUSY);
    if (sent >= maxChannelTopUps) sessionFail(SESSION_CODES.LIMIT);
    forgetTopUps(state);
    state.topUps = { depositedAtomic, sent: sent + 1, sentAt: now };
  });
}

const sentTopUp = ({ store }: BatchSellerContext, transaction: string) =>
  Object.keys(store.read().pending).some((key) => isTopUpOf(key, transaction));

async function confirmTopUp(
  context: BatchSellerContext,
  readDeposit: () => Promise<string | undefined>,
  total: string,
) {
  const { openingConfirmMs = BATCH_SESSION_DEFAULTS.openingConfirmMs } =
    context.options;
  const deadline = performance.now() + openingConfirmMs;
  for (;;) {
    if ((await readDeposit().catch(() => undefined)) === total) return;
    active(context.store.read(), context.options.now());
    if (
      context.disposed ||
      performance.now() + openingConfirmPollMs >= deadline
    )
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    await sleep(openingConfirmPollMs);
  }
}

function recordTopUp({ store, options }: BatchSellerContext, total: string) {
  return store.update((state) => {
    active(state, options.now());
    const { sent } = topUpsOf(state);
    state.topUps = { depositedAtomic: total, sent, sentAt: 0 };
    forgetTopUps(state);
    state.lastActivity = options.now();
  });
}

async function runTopUp(
  context: BatchSellerContext,
  record: BatchRecord,
  request: SessionTopUp,
  total: string,
  sending: (sent: Promise<unknown>) => void,
) {
  const { options, requirements } = context;
  const { chainDeposit, operationMs } = options;
  if (!chainDeposit) return sessionFail(SESSION_CODES.UNAVAILABLE);
  const readDeposit = () =>
    waitBatch(chainDeposit(record.channelId), operationMs);
  const found = await readDeposit();
  if (found !== total) {
    if (found !== request.depositAtomic)
      return sessionFail(SESSION_CODES.UNVERIFIED);
    await admitTopUp(context, request.transaction);
    const sent = sendTopUp(context, record, request);
    sending(sent);
    try {
      requireSettlementResponse(
        await waitBatch(sent, operationMs),
        requirements.network,
      );
    } catch (error) {
      if (!sentTopUp(context, request.transaction)) throw error;
    }
    await confirmTopUp(context, readDeposit, total);
  }
  await recordTopUp(context, total);
}

async function topUpSeller(
  context: BatchSellerContext,
  request: SessionTopUp,
  peer: string,
): Promise<string> {
  const { options, store } = context;
  const record = store.read();
  if (
    peer !== options.terms.buyerNodeId ||
    request.channelId !== record.channelId
  )
    return sessionFail(SESSION_CODES.BINDING);
  active(record, options.now());
  const amount = BigInt(atomic(request.amountAtomic));
  const total = BigInt(atomic(request.depositAtomic)) + amount;
  const confirmed = confirmedDeposit(record);
  if (confirmed === String(total)) return confirmed;
  if (confirmed !== request.depositAtomic)
    return sessionFail(SESSION_CODES.BINDING);
  requireAllowed(record, amount, total);
  requireFeeWire(request.transaction, options.terms.feePayer);
  if (context.disposed) return sessionFail(SESSION_CODES.UNAVAILABLE);
  if (context.topUp) return sessionFail(SESSION_CODES.BUSY);
  let sent: Promise<unknown> | undefined;
  const work = runTopUp(context, record, request, String(total), (sending) => {
    sent = sending.catch(() => undefined).finally(() => (sent = undefined));
  });
  const topUp = work
    .catch(() => undefined)
    .then(() => sent)
    .then(() => forgetFinished(context, request.transaction, String(total)))
    .finally(() => {
      context.topUp = undefined;
    });
  context.topUp = topUp;
  try {
    await work;
  } catch (error) {
    if (error instanceof PaymentSessionError) throw error;
    throw new PaymentSessionError(SESSION_CODES.UNAVAILABLE, { cause: error });
  } finally {
    if (!sent) await topUp;
  }
  return String(total);
}

export async function stopTopUp(context: BatchSellerContext) {
  context.disposed = true;
  if (context.topUp && !context.store.read().settlement)
    await waitBatch(context.topUp, context.options.operationMs).catch(
      () => undefined,
    );
}

export const topUpPort = (
  context: BatchSellerContext,
): Required<Pick<SessionSeller, 'depositAtomic' | 'topUp'>> => ({
  depositAtomic: () => confirmedDeposit(context.store.read()),
  topUp: (request, peer) => topUpSeller(context, request, peer),
});
