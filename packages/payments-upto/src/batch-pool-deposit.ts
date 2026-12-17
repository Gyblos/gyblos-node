import { inspectBatchPool } from './batch-pool';
import { poolFundingPending, returningSeller } from './batch-pool-funding';
import { budget, covers, poolLive } from './batch-pool-live';
import { rowlessDepositRefused } from './batch-pool-slots';
import type { BatchPoolOptions } from './batch-pool-types';

export interface PoolSellerDeposit {
  allowed: boolean;
  pending: boolean;
  sellerChannel: boolean;
  limit: boolean;
  committedAtomic?: string;
}
export async function poolSellerDeposit(
  paths: BatchPoolOptions['paths'],
  sellerNodeId: string,
  total: string | undefined,
  deposit: string,
): Promise<PoolSellerDeposit> {
  const entries = await inspectBatchPool(paths);
  if (entries.some(poolFundingPending))
    return {
      allowed: false,
      pending: true,
      sellerChannel: false,
      limit: false,
    };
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
    : await rowlessDepositRefused(paths, sellerNodeId);
  const limit =
    overCommitted || (!ownRowBlocks && !covers(funds.availableAtomic, deposit));
  return {
    allowed: !sellerChannel && !limit,
    pending: false,
    sellerChannel,
    limit,
    committedAtomic: funds.committedAtomic,
  };
}
export async function poolAllowsSellerDeposit(
  paths: BatchPoolOptions['paths'],
  sellerNodeId: string,
  total: string | undefined,
  deposit: string,
) {
  return (await poolSellerDeposit(paths, sellerNodeId, total, deposit)).allowed;
}
