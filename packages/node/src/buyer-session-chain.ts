// Lazy role-to-batch adapter composition; only a selected priced quote reaches the buyer's signing key.
import { chainForMint } from '@gyblos/config/chain';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { createBuyerObservationRpc } from '@gyblos/payments-upto';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  recoverBatchBuyer,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import type { BuyerPayer } from './buyer-payer';
import { poolWalletFunding } from './buyer-wallet-check';
import { timedRpcFetch, type RpcFetch } from './request-timing';
import { roleSigner, type RoleConfig } from './roles';

const buyerRpc = (rpcUrl: string, fetcher: RpcFetch = globalThis.fetch) =>
  createBuyerObservationRpc(rpcUrl, timedRpcFetch(fetcher));

export const buyerBackendRpcs = (rpcUrl: string, fetcher?: RpcFetch) => ({
  rpc: buyerRpc(rpcUrl, fetcher),
  absenceRpc: buyerRpc(rpcUrl),
});

const filePayer: BuyerPayer = () =>
  roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER);

// Loading the catalog needs no signer; only a verified positive quote may construct a channel backend.
export async function buyerSessionPoolChain(
  role: RoleConfig,
  depositLimitAtomic: string | undefined,
  payer: BuyerPayer = filePayer,
  fetcher?: RpcFetch,
) {
  if (role.role !== P2P_ROLES.BUYER)
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  const paths = batchPoolPathsIn(process.env);
  return openBatchBuyerPool({
    paths,
    ...(depositLimitAtomic !== undefined && {
      totalDepositAtomic: depositLimitAtomic,
    }),
    now: Date.now,
    fund: poolWalletFunding(async (terms, signal) => {
      const backend = openBatchBuyerBackend({
        paths: paths.legacy,
        ...buyerBackendRpcs(role.rpcUrl, fetcher),
        rpcUrl: role.rpcUrl,
        payer: await payer(),
      });
      return backend.availableBalance?.(terms, signal) ?? null;
    }),
    backend: async (paths) => {
      return openBatchBuyerBackend({
        paths,
        ...buyerBackendRpcs(role.rpcUrl, fetcher),
        rpcUrl: role.rpcUrl,
        payer: await payer(),
      });
    },
  });
}

export function buyerExpiredWithdraw(
  role: RoleConfig,
  payer: BuyerPayer = filePayer,
) {
  return async (entry: BatchPoolEntry, signal: AbortSignal) =>
    recoverBatchBuyer({
      paths: entry.legacy
        ? batchPoolPathsIn(process.env).legacy
        : batchPoolChannelPaths(
            batchPoolPathsIn(process.env),
            entry.terms.sellerNodeId,
          ),
      payer: await payer(),
      rpcUrl: role.rpcUrl,
      policy: { network: chainForMint(role.mint).caip2, mint: role.mint },
      signal,
    });
}
