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
import { loadRole, setupRole } from '@gyblos/node/roles';
import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  ensurePrivateDirectory,
  readPrivateFile,
  writePrivateFileOnce,
} from '@gyblos/runtime/private-file';

import { ERRORS, LIMITS } from '../constants';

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
  const environment = process.env;
  const layout = homeLayout(environment);
  const root = layout.root;
  if (
    !environment.GYBLOS_HOME ||
    !isAbsolute(root) ||
    root === sep ||
    root.split(sep).includes('.local') ||
    normalize(root) !== root ||
    !BUYER_ACCOUNT_ID.test(account)
  )
    return refuse();
  const role = P2P_ROLES.BUYER;
  const path = (name: string) => rolePathIn(environment, role, name);
  const marker = path(ROLE_FILES.gatewayOwner);
  if (await exists(root)) {
    const info = await lstat(root);
    if (!info.isDirectory()) return refuse();
    const files = await readdir(root);
    if (files.length > 0 && !(await exists(marker))) return refuse();
  }
  await ensurePrivateDirectory(root);
  await ensurePrivateDirectory(layout.roles.buyer);
  if (await exists(path(ROLE_KEY_FILES.buyer))) return refuse();
  if (!(await exists(marker)))
    await writePrivateFileOnce(marker, account, LIMITS.name);
  if ((await readPrivateFile(marker, LIMITS.name)) !== account) return refuse();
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
  const identity = await initializeBuyer(buyerInitDefaults(network), {
    environment,
    network,
    prepareRole: () => setupRole({ role, mint, walletFree: true }),
  });
  return identity.nodeId;
}
