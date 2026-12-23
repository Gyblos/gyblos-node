import { inspectBatchPool } from './batch-pool';
import { poolFundingPending, returningSeller } from './batch-pool-funding';
import { budget, covers, poolLive } from './batch-pool-live';
import { rowlessDepositRefused } from './batch-pool-slots';
import type { BatchPoolOptions } from './batch-pool-types';

export type PoolSellerDeposit =
  | { allowed: false; pending: true; sellerChannel: false }
  | {
      allowed: boolean;
      pending: false;
      sellerChannel: boolean;
      committedAtomic: string;
    };
export async function poolSellerDeposit(
  paths: BatchPoolOptions['paths'],
  sellerNodeId: string,
  total: string | undefined,
  deposit: string,
): Promise<PoolSellerDeposit> {
  const entries = await inspectBatchPool(paths);
  if (
    entries.some(
      (row) =>
        !row.stored ||
        (row.terms.sellerNodeId === sellerNodeId && poolFundingPending(row)),
    )
  )
    return { allowed: false, pending: true, sellerChannel: false };
  const funds = budget(entries, total, await poolLive(paths, entries));
  const overCommitted =
    total !== undefined && BigInt(funds.committedAtomic) > BigInt(total);
  const existing = entries.find(
    (row) => row.terms.sellerNodeId === sellerNodeId,
  );
  const ownRowBlocks =
    existing !== undefined &&
    !existing.stored?.notCreated &&
    !existing.stored?.openingReturned &&
    !returningSeller(existing);
  const sellerChannel = existing
    ? ownRowBlocks && existing.stored?.empty !== true
    : !overCommitted && (await rowlessDepositRefused(paths, sellerNodeId));
  return {
    allowed:
      !sellerChannel &&
      !overCommitted &&
      (ownRowBlocks || covers(funds.availableAtomic, deposit)),
    pending: false,
    sellerChannel,
    committedAtomic: funds.committedAtomic,
  };
}
