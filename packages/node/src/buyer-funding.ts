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
  entryCommitted,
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

import type { ChannelWhenExhausted } from './buyer-init-constants';
import {
  idleOpenChannels,
  refundableAtomic,
} from './channel-reconcile-job-idle';
import {
  BUYER_PAYMENT_REVIEW,
  BUYER_POOL_REFUSAL,
  type BuyerPoolRefusal,
} from './constants';
import { loadRole } from './roles';
import { sessionApproval } from './session-accounting';
import {
  mayFreeIdleDeposits,
  openingFloorAtomic,
  poolDepositLimit,
} from './session-policy';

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
interface BuyerPoolLimit {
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
interface ShortWallet {
  availableAtomic: string;
  whenExhausted: ChannelWhenExhausted;
  now: number;
}
interface IdleCredit {
  idleAtomic: string;
}
function idleCredit(
  entries: readonly BatchPoolEntry[],
  { automaticChannels }: BuyerApiPolicy,
  sellerNodeId: string,
  { availableAtomic, whenExhausted, now }: ShortWallet,
) {
  const missing = openingFloorAtomic('0') - BigInt(availableAtomic);
  if (
    missing <= 0n ||
    !mayFreeIdleDeposits({ whenExhausted, automaticChannels })
  )
    return undefined;
  let idle = 0n;
  let deposits = 0n;
  const query = { sellerNodeId, now, busy: () => false };
  for (const entry of idleOpenChannels(entries, query)) {
    if (idle >= missing) break;
    idle += refundableAtomic(entry);
    deposits += BigInt(entryCommitted(entry));
  }
  return idle >= missing ? { idleAtomic: String(idle), deposits } : undefined;
}
export async function switchingCredit(
  environment: HomeEnvironment,
  policy: BuyerApiPolicy,
  seller: BuyerSellerChoice,
  wallet?: ShortWallet,
): Promise<Partial<BuyerPoolLimit & IdleCredit> | null> {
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
  const idle = wallet && idleCredit(entries, policy, seller.nodeId, wallet);
  const counted = idle && { idleAtomic: idle.idleAtomic };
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
      : (counted ?? null);
  }
  const deposit = policy.depositAtomic;
  const allowed = (total: string) =>
    poolSellerDeposit(paths, seller.nodeId, total, deposit);
  const check = await allowed(cap);
  if (check.allowed) return counted ?? null;
  const limit = poolLimitOf(check);
  return idle && (await allowed(String(BigInt(cap) + idle.deposits))).allowed
    ? { ...limit, ...counted }
    : limit;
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
