import { isSignature } from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import {
  SESSION_CODES,
  sessionFail,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { savedWithdrawal } from './batch-recovery-attempt';
import type { BatchRecord } from './batch-session-types';
import type {
  channel,
  context,
  ObserverState,
} from './channel-reconcile-evidence-observer';
import { evidenceReader } from './channel-reconcile-evidence-reader';
import {
  receiptQuery,
  rememberClosed,
  settlesTerms,
} from './channel-reconcile-settlement';
import { BUYER_OBSERVATION } from './constants';

type Current = Awaited<ReturnType<typeof context>>;
type Account = Awaited<ReturnType<typeof channel>>;

const { DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;

async function accountNow(
  state: ObserverState,
  { record, tip, signal }: Current,
  read: typeof channel,
) {
  const reader = evidenceReader(state.rpc, signal);
  return { reader, found: await read(state, { record, tip, reader }) };
}

export async function accountState(
  state: ObserverState,
  current: Current,
  read: typeof channel,
) {
  return (await accountNow(state, current, read)).found;
}

export function landedOrTooLong(current: Current, landed: Promise<boolean>) {
  return landed.catch((error: unknown) => {
    if (!current.overflowed()) throw error;
    return true;
  });
}

type Paid = Pick<SessionSettlement, 'chargedAtomic' | 'refundedAtomic'>;

function closes(found: Account, paid: Paid | undefined) {
  if (found?.status !== DISTRIBUTED || !paid) return false;
  const charged = BigInt(paid.chargedAtomic);
  return (
    found.settlement.settled === charged &&
    charged + BigInt(paid.refundedAtomic) >= found.deposit
  );
}

export async function accountCloses(
  state: ObserverState,
  current: Current,
  read: typeof channel,
  proof: SessionSettlement,
) {
  const account = await accountNow(state, current, read).catch(() => undefined);
  return closes(account?.found, proof);
}

function namedTransactions({ pending, settlement }: BatchRecord) {
  const withdrawal = savedWithdrawal(pending);
  return [
    ...new Set([
      ...(settlement ? [settlement.transaction] : []),
      ...(withdrawal ? [withdrawal.attempt.transaction] : []),
      ...Object.values(pending).filter(isSignature).reverse(),
    ]),
  ].slice(0, BUYER_OBSERVATION.maxSentReads);
}

export async function closedWithoutHistory(
  state: ObserverState,
  current: Current,
  read: typeof channel,
): Promise<SessionSettlement | undefined> {
  const { reader, found } = await accountNow(state, current, read);
  if (!found) return sessionFail(SESSION_CODES.UNVERIFIED);
  if (found.status !== DISTRIBUTED) return undefined;
  for (const transaction of namedTransactions(current.record)) {
    const settled = await reader.receipts
      .settlement(receiptQuery(current.record, transaction))
      .catch(() => undefined);
    current.signal.throwIfAborted();
    if (
      settled &&
      closes(found, settled) &&
      settlesTerms(settled, current.record.terms)
    )
      return rememberClosed(current, {
        channelId: settled.channelId,
        chargedAtomic: settled.chargedAtomic,
        refundedAtomic: settled.refundedAtomic,
        transaction,
      });
  }
  return sessionFail(SESSION_CODES.UNVERIFIED);
}
