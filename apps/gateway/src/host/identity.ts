import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, normalize, sep } from 'node:path';

import { solanaChain } from '@gyblos/config/chain';
import {
  homeLayout,
  ROLE_FILES,
  ROLE_KEY_FILES,
  rolePathIn,
} from '@gyblos/config/home';
import type { SolanaNetwork } from '@gyblos/config/network';
import { buyerInitDefaults, initializeBuyer } from '@gyblos/node/buyer-init';
import { loadRole, roleKeyFilesStatus, setupRole } from '@gyblos/node/roles';
import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFileOnce,
} from '@gyblos/runtime/private-file';

import { ERRORS, LIMITS } from '../constants';
import { sharedBuyer } from '../contract';

function refuse(): never {
  throw Error(ERRORS.CONFIG);
}
async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return false;
    return refuse();
  }
}
export async function buyerIdentity(account: string, network: SolanaNetwork) {
  if (!BUYER_ACCOUNT_ID.test(account)) return refuse();
  return ownedIdentity(account, network, true);
}
export async function operatorIdentity(
  slot: string,
  operator: string,
  network: SolanaNetwork,
  initialize: boolean,
) {
  if (
    !sharedBuyer(slot) ||
    !BUYER_ACCOUNT_ID.test(operator) ||
    process.env.GYBLOS_CONFIG !== undefined
  )
    return refuse();
  const node = await ownedIdentity(slot + ':' + operator, network, initialize);
  if (
    (await roleKeyFilesStatus(P2P_ROLES.BUYER, [ROLE_FILES.nodeKey])) !== 'ok'
  )
    return refuse();
  return node;
}
async function ownedIdentity(
  owner: string,
  network: SolanaNetwork,
  initialize: boolean,
) {
  const environment = process.env;
  const layout = homeLayout(environment);
  const root = layout.root;
  if (
    !environment.GYBLOS_HOME ||
    !isAbsolute(root) ||
    root === sep ||
    root.split(sep).includes('.local') ||
    normalize(root) !== root
  )
    return refuse();
  const role = P2P_ROLES.BUYER;
  const path = (name: string) => rolePathIn(environment, role, name);
  const marker = path(ROLE_FILES.gatewayOwner);
  if (!initialize && !(await exists(marker))) return refuse();
  if (await exists(root)) {
    const info = await lstat(root);
    if (!info.isDirectory()) return refuse();
    const files = await readdir(root);
    if (files.length > 0 && !(await exists(marker))) return refuse();
  }
  await ensurePrivateDirectory(root);
  await ensurePrivateDirectory(layout.roles.buyer);
  if (await exists(path(ROLE_KEY_FILES.buyer))) return refuse();
  const limit = Math.max(LIMITS.name, owner.length);
  if (initialize && !(await exists(marker)))
    await writePrivateFileOnce(marker, owner, limit);
  if ((await readPrivateFile(marker, limit)) !== owner) return refuse();
  const mint = solanaChain(network).usdc;
  if (await exists(path(ROLE_FILES.roleConfig))) {
    const saved = await loadRole(role);
    if (
      saved.role !== role ||
      saved.mint !== mint ||
      !(await exists(path(ROLE_FILES.buyerConfig)))
    )
      return refuse();
    return saved.nodeId;
  }
  if (!initialize) return refuse();
  const identity = await initializeBuyer(buyerInitDefaults(network), {
    environment,
    network,
    prepareRole: () => setupRole({ role, mint, walletFree: true }),
  });
  return identity.nodeId;
}
