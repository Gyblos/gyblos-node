import type { UptoSettlementShown } from 'x402-upto-metered';

import { canonicalJson } from '@gyblos/protocol';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { atomic } from './batch-session-checks';
import { confirmedDeposit } from './batch-session-deposit';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import type { context } from './channel-reconcile-evidence-observer';
import { openingProofKey } from './channel-reconcile-evidence-reuse';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

type Current = Awaited<ReturnType<typeof context>>;

export function settlesTerms(
  settled: UptoSettlementShown,
  terms: PaymentSessionTerms,
) {
  const shares = settlementShares(settled.chargedAtomic, terms.protocolFeeBps);
  return (
    BigInt(settled.chargedAtomic) + BigInt(settled.refundedAtomic) >=
      BigInt(terms.depositAtomic) &&
    settled.sellerAtomic === shares.sellerAtomic &&
    settled.feeAtomic === shares.feeAtomic
  );
}

export function receiptQuery(record: BatchRecord, transaction: string) {
  const { terms, channelId } = record;
  return {
    transaction,
    channelId,
    mint: terms.mint,
    maxAtomic: confirmedDeposit(record),
    payer: terms.buyer,
    payTo: terms.payTo,
    treasury: terms.treasury,
    expectedSuccess: true,
  };
}

async function fundedAfter(
  current: Current,
  settled: string,
): Promise<boolean> {
  const transactions = await current.signatures();
  const index = transactions.indexOf(settled);
  if (index === -1) return true;
  const { receipts } = current.reader;
  for (const transaction of transactions.slice(index + 1))
    if (
      (
        await beforeAbort(current.signal, () =>
          receipts.transfer(receiptQuery(current.record, transaction)),
        )
      ).increased
    )
      return true;
  return false;
}

const histories = new WeakMap<
  SessionSettlement,
  { opening: string; terms: string; signal: AbortSignal }
>();

export function rememberClosed(
  current: Pick<Current, 'record' | 'signal'>,
  settlement: SessionSettlement,
) {
  histories.set(settlement, {
    opening: openingProofKey(current.record),
    terms: canonicalJson(current.record.terms),
    signal: current.signal,
  });
  return Object.freeze(settlement);
}

export async function settlementProof(
  current: Current,
  settlement: SessionSettlement,
) {
  const increased = await fundedAfter(current, settlement.transaction).catch(
    () => true,
  );
  if (!increased && !current.signal.aborted)
    return rememberClosed(current, settlement);
  return Object.freeze(settlement);
}

export function checkClosedSettlement(
  proof: SessionSettlement,
  record: BatchRecord,
) {
  const history = histories.get(proof);
  if (
    !history ||
    history.signal.aborted ||
    history.opening !== openingProofKey(record) ||
    history.terms !== canonicalJson(record.terms)
  )
    sessionFail(SESSION_CODES.UNVERIFIED);
}

export async function acceptClosedSettlement(
  store: BatchStore,
  proof: SessionSettlement,
  exactCharge: boolean,
) {
  const current = store.read();
  if (
    proof.channelId !== current.channelId ||
    (exactCharge && proof.chargedAtomic !== current.cumulativeAtomic) ||
    BigInt(atomic(proof.chargedAtomic)) > BigInt(current.cumulativeAtomic) ||
    BigInt(atomic(proof.refundedAtomic)) + BigInt(proof.chargedAtomic) <
      BigInt(confirmedDeposit(current)) ||
    !proof.transaction
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  checkClosedSettlement(proof, current);
  const settlement = { ...proof };
  await store.update((state) => {
    state.settlement = settlement;
    state.state = SESSION_STATES.CLOSED;
    delete state.pending[BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED];
  });
  return settlement;
}
