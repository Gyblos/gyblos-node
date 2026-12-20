import {
  createUptoReceiptReader,
  UPTO_FINAL_COMMITMENT,
} from 'x402-upto-metered';

import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { atomic } from './batch-session-checks';
import type { BatchStore } from './batch-session-store';
import { beforeAbort } from './buyer-observation-rpc';
import { observationSdk } from './buyer-observation-sdk';
import type {
  context,
  ObserverState,
} from './channel-reconcile-evidence-observer';

type Current = Awaited<ReturnType<typeof context>>;

async function fundedAfter(
  state: ObserverState,
  current: Current,
  settled: string,
): Promise<boolean> {
  const transactions = await current.signatures();
  const index = transactions.indexOf(settled);
  if (index === -1) return true;
  const { terms } = state;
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
            required: true,
          }),
        )
      ).increased
    )
      return true;
  return false;
}

const verifyHistory = Symbol();

interface SettlementProof extends SessionSettlement {
  [verifyHistory]?: () => Promise<boolean>;
}

export function settlementProof(
  state: ObserverState,
  current: Current,
  settlement: SessionSettlement,
) {
  Object.defineProperty(settlement, verifyHistory, {
    value: async () => {
      const increased = await fundedAfter(
        state,
        current,
        settlement.transaction,
      );
      current.signal.throwIfAborted();
      return increased;
    },
  });
  return Object.freeze(settlement);
}

export async function checkClosedSettlement(proof: SettlementProof) {
  if (await proof[verifyHistory]?.().catch(() => true))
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
  await checkClosedSettlement(proof);
  const settlement = { ...proof };
  await store.update((state) => {
    state.settlement = settlement;
    state.state = SESSION_STATES.CLOSED;
  });
  return settlement;
}
