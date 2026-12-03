import { chainForMint } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  recoverBatchBuyer,
  recoverBatchPool,
  type BatchRecoveryOptions,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
} from '@gyblos/runtime/private-file';

import { buyerChannelSource } from './buyer-recovery-channels';
import { NODE_ERROR_CODES } from './constants';
import { NodeError } from './errors';
import { loadRole, type RoleConfig } from './roles';
import { readGenesis, type GenesisReader } from './seller-chain';

async function buyerWithdrawPolicy(
  role: RoleConfig,
  genesis: GenesisReader = readGenesis,
) {
  if (role.role !== P2P_ROLES.BUYER)
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
  const chain = chainForMint(role.mint);
  if ((await genesis(role.rpcUrl).catch(() => undefined)) !== chain.genesis)
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_NETWORK_MISMATCH);
  return {
    rpcUrl: role.rpcUrl,
    policy: { network: chain.caip2, mint: role.mint },
  };
}

export async function withdrawBuyerChannel(
  options: Omit<BatchRecoveryOptions, 'paths'> & {
    environment: HomeEnvironment;
    channelId: string;
  },
): Promise<BatchRecoveryResult | null> {
  const { environment, channelId, ...recovery } = options;
  const paths = batchPoolPathsIn(environment);
  const lock = await ensurePrivatePaymentPaths({
    directory: paths.directory,
    lock: paths.runtimeLock,
  })
    .then(() => acquireProcessLock(paths.runtimeLock))
    .catch(() => {
      throw new NodeError(NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE);
    });
  try {
    const source = await buyerChannelSource(paths);
    if (!source.pooled) {
      if (source.channels[0]?.stored?.snapshot.channelId !== channelId)
        return null;
      return (
        (await recoverBatchBuyer({ ...recovery, paths: paths.legacy })) ?? null
      );
    }
    const results = await recoverBatchPool({ ...recovery, paths, channelId });
    return results.find((result) => result.channelId === channelId) ?? null;
  } finally {
    await lock.release();
  }
}
export function buyerChannelWithdraw(
  genesis: GenesisReader = readGenesis,
  batchRpc?: BatchRecoveryOptions['rpc'],
) {
  return async (
    environment: HomeEnvironment,
    payer: BatchRecoveryOptions['payer'],
    channelId: string,
  ): Promise<BatchRecoveryResult | null> => {
    const role = await loadRole(P2P_ROLES.BUYER, environment);
    const { rpcUrl, policy } = await buyerWithdrawPolicy(role, genesis);
    return withdrawBuyerChannel({
      environment,
      payer,
      rpcUrl,
      policy,
      channelId,
      ...(batchRpc ? { rpc: batchRpc } : {}),
    });
  };
}
