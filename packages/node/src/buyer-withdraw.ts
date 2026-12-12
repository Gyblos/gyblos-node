import { chainForMint } from '@gyblos/config/chain';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  WITHDRAW_STEPS,
  type UptoBuyerWithdrawStep,
} from '@gyblos/payments-upto';
import {
  recoverBatchPool,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
} from '@gyblos/runtime/private-file';

import { buyerWithdrawDiagnostics } from './buyer-withdraw-diagnostics';
import { readGenesis, type GenesisReader } from './chain-payments';
import { NODE_ERROR_CODES } from './constants';
import { NodeError } from './errors';
import { roleSigner, type RoleConfig } from './roles';

export { WITHDRAW_STEPS, type UptoBuyerWithdrawStep };
type BuyerWithdrawalResult = BatchRecoveryResult;

export async function buyerPoolLock(
  paths: ReturnType<typeof batchPoolPathsIn>,
) {
  return ensurePrivatePaymentPaths({
    directory: paths.directory,
    lock: paths.runtimeLock,
  })
    .then(() => acquireProcessLock(paths.runtimeLock))
    .catch(() => {
      throw new NodeError(NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE);
    });
}

export async function buyerWithdrawPolicy(
  role: RoleConfig,
  genesis: GenesisReader = readGenesis,
): Promise<{ rpcUrl: string; policy: { network: string; mint: string } }> {
  if (role.role !== P2P_ROLES.BUYER)
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
  const chain = chainForMint(role.mint);
  const served = await genesis(role.rpcUrl).catch(() => undefined);
  if (served !== chain.genesis)
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_NETWORK_MISMATCH);
  return {
    rpcUrl: role.rpcUrl,
    policy: { network: chain.caip2, mint: role.mint },
  };
}
export function buyerChainWithdraw(
  genesis: GenesisReader = readGenesis,
  batchRpc?: BatchRecoveryOptions['rpc'],
  diagnostics?: DiagnosticSink,
): (
  role: RoleConfig,
  report: (result: BuyerWithdrawalResult) => Promise<void>,
) => Promise<BuyerWithdrawalResult[]> {
  const channel = buyerWithdrawDiagnostics(diagnostics);
  return async (inputRole, report) =>
    channel(async (reportFailure) => {
      const role = { ...inputRole };
      if (role.role !== P2P_ROLES.BUYER)
        throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
      const paths = batchPoolPathsIn(process.env);
      const lock = await buyerPoolLock(paths);
      try {
        const { rpcUrl, policy } = await buyerWithdrawPolicy(role, genesis);
        const payer = await roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER).catch(
          () => {
            throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
          },
        );
        const batch = await recoverBatchPool({
          paths,
          payer,
          rpcUrl,
          diagnostics,
          policy,
          ...(batchRpc ? { rpc: batchRpc } : {}),
        });
        for (const result of batch) {
          if (result.failure !== null) reportFailure(result);
          await report(result);
        }
        return batch;
      } finally {
        await lock.release();
      }
    });
}
