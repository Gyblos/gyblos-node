import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { canonicalJson } from '@gyblos/protocol';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import {
  depositsInFlight,
  poolAvailableBalance,
  refreshLive,
  spendableAtomic,
  type PoolContext,
} from './batch-pool-authority';
import { budget } from './batch-pool-live';
import { poolChild } from './batch-pool-store';
import type { BatchBuyerPool, PoolTopUp } from './batch-pool-types';
import { confirmedDeposit } from './batch-session-deposit';
import type { serial } from './batch-session-store';
import type { UnconfirmedDeposit } from './batch-session-types';

const lowest = (...values: bigint[]) =>
  values.reduce((least, value) => (value < least ? value : least));

function budgetRoom(context: PoolContext, id: string, unspent: bigint) {
  const { store, total, live } = context;
  if (total === undefined) return undefined;
  const others = budget(
    store.read().entries.filter((entry) => entry.terms.sellerNodeId !== id),
    total,
    live,
  );
  return (
    BigInt(total) -
    BigInt(others.committedAtomic) -
    (live.retired.get(id) ?? 0n) -
    unspent
  );
}

async function heldDeposits(context: PoolContext, id: string) {
  const held = await depositsInFlight(context, id);
  const terms = context.store.read().entries.map((entry) => entry.terms);
  return { ...held, basis: canonicalJson({ ...held, terms }) };
}

export function poolTopUp(
  context: PoolContext,
  exclusive: ReturnType<typeof serial>,
): NonNullable<BatchBuyerPool['topUp']> {
  return async (terms, request, sign, signal) => {
    const id = terms.sellerNodeId;
    const read = (unconfirmed: readonly UnconfirmedDeposit[]) =>
      poolAvailableBalance(context.options, terms, signal, unconfirmed);
    const { basis, unconfirmed } = await exclusive(() =>
      heldDeposits(context, id),
    );
    const balance = await read(unconfirmed);
    return exclusive(async () => {
      const now = await heldDeposits(context, id);
      const free = await spendableAtomic(
        context,
        id,
        now.basis === basis ? async () => balance : read,
      );
      return signTopUp(context, id, request, free, sign);
    });
  };
}

async function signTopUp(
  context: PoolContext,
  id: string,
  { channelId, targetAtomic, minimumAtomic, reservedAtomic }: PoolTopUp,
  free: string | null,
  sign: (amountAtomic: string) => Promise<SessionTopUp>,
): Promise<SessionTopUp | undefined> {
  const { options, live, rowFor } = context;
  const row = rowFor(id);
  const record = await poolChild(options.paths, row);
  if (
    !row.ready ||
    record.channelId !== channelId ||
    record.state !== SESSION_STATES.OPEN
  )
    return sessionFail(SESSION_CODES.BINDING);
  await refreshLive(context, id);
  if (live.unfunded.has(id)) return sessionFail(SESSION_CODES.CLOSED);
  if (free === null) return undefined;
  const unspent =
    BigInt(confirmedDeposit(record)) - BigInt(record.cumulativeAtomic);
  const amount = lowest(
    BigInt(targetAtomic),
    BigInt(free) - reservedAtomic,
    budgetRoom(context, id, unspent) ?? BigInt(targetAtomic),
    BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic) - unspent,
    BigInt(BATCH_SESSION_DEFAULTS.maxChannelDepositAtomic) -
      BigInt(confirmedDeposit(record)),
  );
  if (
    amount < minimumAtomic ||
    amount < BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)
  )
    return undefined;
  try {
    return await sign(String(amount));
  } finally {
    await refreshLive(context, id);
  }
}
