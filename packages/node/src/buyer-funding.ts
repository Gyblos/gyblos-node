// Read-only desktop funding observations use the active buyer role, never the wallet selector.
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { chainForMint } from '@gyblos/config/chain';
import { type HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  finalizedRequestCharge,
  inspectBatchPool,
  poolAllowsSellerDeposit,
  poolFundingPending,
  rowlessDepositRefused,
} from '@gyblos/payments-upto/batch-session';
import type {
  BuyerApiPolicy,
  BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { loadRole } from './roles';
import { poolDepositLimit } from './session-policy';

export {
  buyerSolBalance,
  buyerUsdcBalance,
} from '@gyblos/payments-upto/buyer-funding';
export async function localFundingRole(
  environment: HomeEnvironment,
  policy: BuyerApiPolicy,
) {
  const chain = chainForMint(policy.mint);
  if (policy.network !== chain.caip2 || policy.mint !== chain.usdc) return null;
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  return role.role === P2P_ROLES.BUYER &&
    role.buyer === policy.payer &&
    role.mint === policy.mint
    ? role
    : null;
}
export async function switchingCredit(
  environment: HomeEnvironment,
  policy: BuyerApiPolicy,
  seller: BuyerSellerChoice,
) {
  if (!policy.depositAtomic) return null;
  const paths = batchPoolPathsIn(environment);
  const entries = await inspectBatchPool(paths);
  if (entries.some(poolFundingPending)) return { poolLimited: true as const };
  if (
    entries.some(
      (row) =>
        row.terms.sellerNodeId === seller.nodeId &&
        row.stored?.snapshot.state === SESSION_STATES.OPEN,
    )
  )
    return null;
  const cap = poolDepositLimit(policy);
  if (cap === undefined || cap === NO_SPENDING_CAP_ATOMIC) {
    const hasRow = entries.some(
      (row) => row.terms.sellerNodeId === seller.nodeId,
    );
    return !hasRow && (await rowlessDepositRefused(paths, seller.nodeId))
      ? { poolLimited: true as const }
      : null;
  }
  const allowed = await poolAllowsSellerDeposit(
    paths,
    seller.nodeId,
    cap,
    policy.depositAtomic,
  );
  return allowed ? null : { poolLimited: true as const };
}

export async function reviewDesktopCharge(
  environment: HomeEnvironment,
  ref: import('./desktop-opening').DesktopRequestBinding,
  policy: BuyerApiPolicy,
  signal?: AbortSignal,
) {
  const role = await localFundingRole(environment, policy);
  if (!role) return undefined;
  const pool = batchPoolPathsIn(environment);
  for (const paths of [
    pool.legacy,
    batchPoolChannelPaths(pool, ref.sellerNodeId),
  ]) {
    const result = await finalizedRequestCharge(
      paths,
      role.rpcUrl,
      ref,
      policy,
      signal,
    );
    if (result) return result;
  }
  return undefined;
}
