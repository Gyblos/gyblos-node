// Read-only desktop funding observations use the active buyer role, never the wallet selector.
import { setTimeout as delay } from 'node:timers/promises';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { chainForMint } from '@gyblos/config/chain';
import { type HomeEnvironment } from '@gyblos/config/home';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  acceptedRequestCharge,
  finalizedRequestCharge,
  inspectBatchPool,
  poolSellerDeposit,
  rowlessDepositRefused,
  type BatchPoolEntry,
  type PoolSellerDeposit,
} from '@gyblos/payments-upto/batch-session';
import type {
  BuyerApiPolicy,
  BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import {
  BUYER_PAYMENT_REVIEW,
  BUYER_POOL_REFUSAL,
  type BuyerPoolRefusal,
} from './constants';
import { loadRole } from './roles';
import { sessionApproval } from './session-accounting';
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
export interface BuyerPoolLimit {
  poolLimited: true;
  poolRefusal?: BuyerPoolRefusal;
  poolCommittedAtomic?: string;
}
function poolLimitOf(check: PoolSellerDeposit): BuyerPoolLimit {
  if (check.pending)
    return { poolLimited: true, poolRefusal: BUYER_POOL_REFUSAL.PENDING };
  if (check.sellerChannel)
    return {
      poolLimited: true,
      poolRefusal: BUYER_POOL_REFUSAL.SELLER_CHANNEL,
    };
  return {
    poolLimited: true,
    poolRefusal: BUYER_POOL_REFUSAL.LIMIT,
    poolCommittedAtomic: check.committedAtomic,
  };
}
export async function switchingCredit(
  environment: HomeEnvironment,
  policy: BuyerApiPolicy,
  seller: BuyerSellerChoice,
): Promise<BuyerPoolLimit | null> {
  if (!policy.depositAtomic) return null;
  const paths = batchPoolPathsIn(environment);
  const entries = await inspectBatchPool(paths);
  const own = (row: BatchPoolEntry) => row.terms.sellerNodeId === seller.nodeId;
  if (entries.some((row) => !own(row) && !row.stored))
    return { poolLimited: true, poolRefusal: BUYER_POOL_REFUSAL.PENDING };
  if (
    entries.some(
      (row) =>
        own(row) &&
        (row.requestId !== null ||
          row.stored?.snapshot.state === SESSION_STATES.OPEN),
    )
  )
    return null;
  const cap = poolDepositLimit(policy);
  if (cap === undefined || cap === NO_SPENDING_CAP_ATOMIC) {
    const hasRow = entries.some(
      (row) => row.terms.sellerNodeId === seller.nodeId,
    );
    return !hasRow && (await rowlessDepositRefused(paths, seller.nodeId))
      ? {
          poolLimited: true,
          poolRefusal: BUYER_POOL_REFUSAL.SELLER_CHANNEL,
        }
      : null;
  }
  const check = await poolSellerDeposit(
    paths,
    seller.nodeId,
    cap,
    policy.depositAtomic,
  );
  return check.allowed ? null : poolLimitOf(check);
}

async function firstCharge<P, T>(
  channels: readonly P[],
  read: (paths: P) => Promise<T | undefined>,
) {
  for (const paths of channels) {
    const charge = await read(paths);
    if (charge) return charge;
  }
  return undefined;
}

async function acceptedDesktopCharge(
  ...request: Parameters<typeof acceptedRequestCharge>
) {
  const accepted = await acceptedRequestCharge(...request).catch(
    () => undefined,
  );
  if (!accepted) return undefined;
  const { chargedAtomic, ...channel } = accepted;
  return {
    chargeAtomic: chargedAtomic,
    transaction: null,
    sessionApproval: sessionApproval({
      approvedAtomic: chargedAtomic,
      ...channel,
    }),
  };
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
  const channels = [pool.legacy, batchPoolChannelPaths(pool, ref.sellerNodeId)];
  const accepted = () =>
    firstCharge(channels, (paths) => acceptedDesktopCharge(paths, ref, policy));
  const known = await accepted();
  if (known) return known;
  const chain = new AbortController();
  const ended = signal ? AbortSignal.any([signal, chain.signal]) : chain.signal;
  const settled = firstCharge(channels, (paths) =>
    finalizedRequestCharge(paths, role.rpcUrl, ref, policy, ended, pool),
  ).then((charge) => ({ charge }));
  try {
    for (;;) {
      const read = await Promise.race([
        settled,
        delay(BUYER_PAYMENT_REVIEW.acceptedMs, undefined, { signal: ended }),
      ]);
      if (read) return read.charge;
      const charge = await accepted();
      if (charge) return charge;
    }
  } finally {
    chain.abort();
  }
}
