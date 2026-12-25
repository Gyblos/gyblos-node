import { setTimeout as sleep } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { requireSettlementResponse } from './batch-sdk-diagnostics';
import { atomic } from './batch-session-checks';
import { active } from './batch-session-common';
import { confirmedDeposit } from './batch-session-deposit';
import type { BatchRecord, BatchSellerContext } from './batch-session-types';
import { waitBatch } from './batch-session-wait';
import { BATCH_TOP_UP_PENDING } from './constants';
import { assertFeeWire } from './fee-payer';

const {
  minDepositAtomic,
  maxDepositAtomic,
  maxChannelDepositAtomic,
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

function forgetTopUps({ pending }: BatchRecord, kept?: string) {
  for (const [key, signature] of Object.entries(pending)) {
    if (
      !key.startsWith(BATCH_TOP_UP_PENDING) ||
      (kept !== undefined && key.includes(kept))
    )
      continue;
    delete pending[key];
    for (const wire of Object.keys(pending))
      if (wire.includes(signature)) delete pending[wire];
  }
}

const sentTopUp = ({ store }: BatchSellerContext, transaction: string) =>
  Object.keys(store.read().pending).some(
    (key) => key.startsWith(BATCH_TOP_UP_PENDING) && key.includes(transaction),
  );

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
    state.depositedAtomic = total;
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
    await context.store.update((state) =>
      forgetTopUps(state, request.transaction),
    );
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

export async function topUpSeller(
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
  if (context.topUp || context.disposed) return sessionFail(SESSION_CODES.BUSY);
  let sent: Promise<unknown> | undefined;
  const work = runTopUp(context, record, request, String(total), (sending) => {
    sent = sending;
  });
  const topUp = work
    .catch(() => undefined)
    .then(() => sent?.catch(() => undefined))
    .finally(() => {
      context.topUp = undefined;
    });
  context.topUp = topUp;
  await work;
  return String(total);
}

export async function stopTopUp(context: BatchSellerContext) {
  context.disposed = true;
  if (context.topUp)
    await waitBatch(context.topUp, context.options.operationMs).catch(
      () => undefined,
    );
}
