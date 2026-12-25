import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { refreshLive, type PoolContext } from './batch-pool-authority';
import { budget } from './batch-pool-live';
import { poolChild } from './batch-pool-store';
import type { PoolTopUp } from './batch-pool-types';
import { confirmedDeposit } from './batch-session-deposit';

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

export async function topUpPoolEntry(
  context: PoolContext,
  id: string,
  { channelId, targetAtomic, minimumAtomic, reservedAtomic }: PoolTopUp,
  spendable: () => Promise<string | null>,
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
  const free = await spendable();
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
