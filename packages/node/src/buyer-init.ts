// Creates initial buyer settings privately and exclusively; role preparation is a host-supplied port.
// Existing settings and role state are never replaced; no network, inference or payment is started.
import { lstat } from 'node:fs/promises';

import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  checkPrivateDirectory,
  ensurePrivateDirectory,
} from '@gyblos/runtime/private-file';

import {
  buyerConfigPaths,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { BUYER_INIT_CODES } from './buyer-init-constants';
import { buildBuyerInit, BuyerInitError } from './buyer-init-plan';
import type { GenesisReader } from './chain-payments';
import { assertRoleHome } from './home';
import { loadRole, parseRoleConfig, type RoleConfig } from './roles';

export {
  buildBuyerInit,
  buyerInitDefaults,
  buyerInitFields,
  buyerInitModelNeedsConfirmation,
  BuyerInitError,
  validateBuyerInitField,
  type BuyerInitAnswers,
  type BuyerInitPlan,
} from './buyer-init-plan';

export async function checkBuyerInit(environment: HomeEnvironment) {
  try {
    await assertRoleHome(P2P_ROLES.BUYER, environment);
    await checkPrivateDirectory(rolePathIn(environment, P2P_ROLES.BUYER, ''));
    const paths = buyerConfigPaths(environment);
    return {
      path: paths.config,
      exists:
        (await selectionExists(paths.config)) ||
        (await selectionExists(paths.legacy)),
    };
  } catch {
    throw new BuyerInitError(BUYER_INIT_CODES.UNAVAILABLE);
  }
}

export async function buyerHomeNetwork(environment: HomeEnvironment) {
  if (
    !(await selectionExists(
      rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
    ))
  )
    return undefined;
  const role = await loadRole(P2P_ROLES.BUYER, environment).catch(() => {
    throw new BuyerInitError(BUYER_INIT_CODES.UNAVAILABLE);
  });
  return Object.values(SOLANA_NETWORKS).find(
    (network) => solanaChain(network).usdc === role.mint,
  );
}

export async function checkBuyerHome(
  environment: HomeEnvironment,
  network: SolanaNetwork,
) {
  const home = await checkBuyerInit(environment);
  const existing = home.exists
    ? undefined
    : await buyerHomeNetwork(environment);
  if (existing !== undefined && existing !== network)
    throw new BuyerInitError(BUYER_INIT_CODES.NETWORK_CHANGE);
  return home;
}

export interface BuyerInitOptions {
  environment: HomeEnvironment;
  network?: SolanaNetwork;
  signal?: AbortSignal;
  genesis?: GenesisReader;
  prepareRole(): Promise<RoleConfig>;
}
async function selectionExists(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  return true;
}
async function requireNewFile(paths: { config: string; legacy: string }) {
  if (
    (await selectionExists(paths.config)) ||
    (await selectionExists(paths.legacy))
  )
    throw new BuyerInitError(BUYER_INIT_CODES.EXISTS);
}
export async function checkBuyerRpc(
  rpcUrl: string,
  network: SolanaNetwork,
  genesis: GenesisReader,
) {
  if (
    (await genesis(rpcUrl).catch(() => undefined)) !==
    solanaChain(network).genesis
  )
    throw new BuyerInitError(BUYER_INIT_CODES.NETWORK);
}
export async function initializeBuyer(
  input: unknown,
  options: BuyerInitOptions,
): Promise<{ path: string; buyer: string; nodeId: string }> {
  const { environment, network = SOLANA_NETWORKS.DEVNET } = options;
  const plan = buildBuyerInit(input, network);
  try {
    options.signal?.throwIfAborted();
    await assertRoleHome(P2P_ROLES.BUYER, environment);
    await ensurePrivateDirectory(rolePathIn(environment, P2P_ROLES.BUYER, ''));
    const lock = await acquireProcessLock(
      rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
    );
    try {
      const paths = buyerConfigPaths(environment);
      const path = paths.config;
      await requireNewFile(paths);
      options.signal?.throwIfAborted();
      const role = parseRoleConfig(await options.prepareRole());
      options.signal?.throwIfAborted();
      if (
        role.role !== P2P_ROLES.BUYER ||
        role.mint !== solanaChain(network).usdc
      )
        throw new BuyerInitError(BUYER_INIT_CODES.UNAVAILABLE);
      if (options.genesis)
        await checkBuyerRpc(role.rpcUrl, network, options.genesis);
      options.signal?.throwIfAborted();
      await lock.verify();
      options.signal?.throwIfAborted();
      await writeBuyerConfigDocument(path, plan, { exclusive: true });
      return { path, buyer: role.buyer, nodeId: role.nodeId };
    } finally {
      await lock.release();
    }
  } catch (error) {
    if (error instanceof BuyerInitError) throw error;
    throw new BuyerInitError(BUYER_INIT_CODES.UNAVAILABLE);
  }
}
