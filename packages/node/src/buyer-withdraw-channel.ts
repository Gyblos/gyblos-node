import type { HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  recoverBatchPool,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { buyerPoolLock, buyerWithdrawPolicy } from './buyer-withdraw';
import { buyerWithdrawDiagnostics } from './buyer-withdraw-diagnostics';
import { readGenesis, type GenesisReader } from './chain-payments';
import { loadRole } from './roles';

export async function withdrawBuyerChannel(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    environment: HomeEnvironment;
    channelId: string;
  },
): Promise<BatchRecoveryResult | null> {
  const { environment, channelId, ...recovery } = options;
  const paths = batchPoolPathsIn(environment);
  const lock = await buyerPoolLock(paths);
  try {
    const results = await recoverBatchPool({ ...recovery, paths, channelId });
    return results.find((result) => result.channelId === channelId) ?? null;
  } finally {
    await lock.release();
  }
}
export function buyerChannelWithdraw({
  genesis = readGenesis,
  batchRpc,
  diagnostics,
}: {
  genesis?: GenesisReader;
  batchRpc?: BatchRecoveryOptions['rpc'];
  diagnostics?: DiagnosticSink;
} = {}) {
  const channel = buyerWithdrawDiagnostics(diagnostics);
  return (
    environment: HomeEnvironment,
    payer: () => Promise<BatchRecoveryOptions['payer']>,
    channelId: string,
  ): Promise<BatchRecoveryResult | null> =>
    channel(async (reportFailure) => {
      const signer = await payer();
      const role = await loadRole(P2P_ROLES.BUYER, environment);
      const { rpcUrl, policy } = await buyerWithdrawPolicy(role, genesis);
      const result = await withdrawBuyerChannel({
        environment,
        payer: signer,
        rpcUrl,
        policy,
        channelId,
        ...(batchRpc ? { rpc: batchRpc } : {}),
      });
      if (result && result.failure !== null) reportFailure(result);
      return result;
    });
}
