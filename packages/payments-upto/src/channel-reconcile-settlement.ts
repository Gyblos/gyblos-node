import {
  createUptoReceiptReader,
  UPTO_FINAL_COMMITMENT,
} from 'x402-upto-metered';

import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { atomic } from './batch-session-checks';
import type { BatchStore } from './batch-session-store';
import type { BatchRecord } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import { observationSdk } from './buyer-observation-sdk';
import type {
  context,
  ObserverState,
} from './channel-reconcile-evidence-observer';
import { openingProofKey } from './channel-reconcile-evidence-reuse';

type Current = Awaited<ReturnType<typeof context>>;

async function fundedAfter(
  state: ObserverState,
  current: Current,
  settled: string,
): Promise<boolean> {
  const transactions = await current.signatures();
  const index = transactions.indexOf(settled);
  if (index === -1) return true;
  const { terms } = current.record;
  const receipts = createUptoReceiptReader(
    observationSdk(state.rpc, current.signal),
    UPTO_FINAL_COMMITMENT,
  );
  for (const transaction of transactions.slice(index + 1))
    if (
      (
        await beforeAbort(current.signal, () =>
          receipts.transfer({
            transaction,
            channelId: current.record.channelId,
            mint: terms.mint,
            maxAtomic: terms.depositAtomic,
            payer: terms.buyer,
            payTo: terms.payTo,
            treasury: terms.treasury,
            expectedSuccess: true,
          }),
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

export async function settlementProof(
  state: ObserverState,
  current: Current,
  settlement: SessionSettlement,
) {
  const increased = await fundedAfter(
    state,
    current,
    settlement.transaction,
  ).catch(() => true);
  if (!increased && !current.signal.aborted)
    histories.set(settlement, {
      opening: openingProofKey(current.record),
      terms: canonicalJson(current.record.terms),
      signal: current.signal,
    });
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
    BigInt(atomic(proof.refundedAtomic)) + BigInt(proof.chargedAtomic) !==
      BigInt(current.terms.depositAtomic) ||
    !proof.transaction
  )
    return sessionFail(SESSION_CODES.UNVERIFIED);
  checkClosedSettlement(proof, current);
  const settlement = { ...proof };
  await store.update((state) => {
    state.settlement = settlement;
    state.state = SESSION_STATES.CLOSED;
  });
  return settlement;
}
