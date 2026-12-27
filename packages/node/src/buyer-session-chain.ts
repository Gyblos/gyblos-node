// Lazy role-to-batch adapter composition; only a selected priced quote reaches the buyer's signing key.
import { chainForMint } from '@gyblos/config/chain';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import {
  BUYER_RPC_READ_DIAGNOSTICS,
  createBuyerObservationRpc,
  type ObservationFailure,
} from '@gyblos/payments-upto';
import {
  openBatchBuyerBackend,
  openBatchBuyerPool,
  recoverBatchBuyer,
  type AwaitedQuestions,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import type { BuyerPayer } from './buyer-payer';
import { poolWalletFunding } from './buyer-wallet-check';
import { timedRpcFetch, type RpcFetch } from './request-timing';
import { roleSigner, type RoleConfig } from './roles';

function reportFailedRead(sink?: DiagnosticSink) {
  const { component, operation, phases, codes } = BUYER_RPC_READ_DIAGNOSTICS;
  const diagnostics = createDiagnostics({
    component,
    operation,
    phases,
    codes: Object.values(codes),
    sink,
  });
  return ({ method, code }: ObservationFailure) =>
    diagnostics
      .start()
      .report({ phase: method, code, level: DIAGNOSTIC_LEVELS.WARN });
}

const buyerRpc = (
  rpcUrl: string,
  fetcher: RpcFetch = globalThis.fetch,
  sink?: DiagnosticSink,
) =>
  createBuyerObservationRpc(
    rpcUrl,
    timedRpcFetch(fetcher),
    undefined,
    reportFailedRead(sink),
  );

export const buyerBackendRpcs = (
  rpcUrl: string,
  fetcher?: RpcFetch,
  sink?: DiagnosticSink,
) => ({
  rpc: buyerRpc(rpcUrl, fetcher, sink),
  absenceRpc: buyerRpc(rpcUrl, undefined, sink),
});

const filePayer: BuyerPayer = () =>
  roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER);

// Loading the catalog needs no signer; only a verified positive quote may construct a channel backend.
export async function buyerSessionPoolChain(
  role: RoleConfig,
  depositLimitAtomic: string | undefined,
  payer: BuyerPayer = filePayer,
  fetcher?: RpcFetch,
  sink?: DiagnosticSink,
  awaited?: AwaitedQuestions,
) {
  if (role.role !== P2P_ROLES.BUYER)
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  const paths = batchPoolPathsIn(process.env);
  const open = async (channel: typeof paths.legacy) =>
    openBatchBuyerBackend({
      paths: channel,
      ...buyerBackendRpcs(role.rpcUrl, fetcher, sink),
      rpcUrl: role.rpcUrl,
      payer: await payer(),
      awaited,
    });
  return openBatchBuyerPool({
    paths,
    ...(depositLimitAtomic !== undefined && {
      totalDepositAtomic: depositLimitAtomic,
    }),
    now: Date.now,
    fund: poolWalletFunding(
      async (...read) =>
        (await open(paths.legacy)).availableBalance?.(...read) ?? null,
    ),
    backend: open,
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
      waitForFinal: false,
    });
}
