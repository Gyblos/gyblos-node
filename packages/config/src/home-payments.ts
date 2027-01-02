import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';

import {
  DEFAULT_HOMES,
  HOME_ENVIRONMENT,
  homeLayout,
  ROLE_DIRECTORIES,
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
  type HomeRole,
} from './home';

export const RECEIPT_FILES = {
  state: 'receipts-v1.json',
  lock: 'receipts-v1.lock',
} as const;
export function receiptPathsIn(environment: HomeEnvironment, role: HomeRole) {
  const directory = rolePathIn(environment, role, ROLE_FILES.receipts);
  return {
    directory,
    state: join(directory, RECEIPT_FILES.state),
    lock: join(directory, RECEIPT_FILES.lock),
  };
}

export const BATCH_SESSION_FILES = {
  state: 'batch-session-v1.json',
  lock: 'batch-session.lock',
  scan: 'batch-scan-v1.json',
} as const;
export function batchSessionPathsIn(
  environment: HomeEnvironment,
  role: HomeRole,
) {
  const directory = rolePathIn(environment, role, ROLE_FILES.payments);
  return {
    directory,
    state: join(directory, BATCH_SESSION_FILES.state),
    lock: join(directory, BATCH_SESSION_FILES.lock),
    scan: join(directory, BATCH_SESSION_FILES.scan),
  };
}
export function batchGenerationScanPath(
  paths: { directory: string; scan: string },
  channelId: string,
): string {
  if (!paths.scan) return '';
  return join(
    paths.directory,
    `${BATCH_SESSION_FILES.scan.replace(/\.json$/, '')}-${channelId}.json`,
  );
}

export const BATCH_POOL_FILES = {
  state: 'batch-pool-v1.json',
  lock: 'batch-pool.lock',
  channels: 'batch-channels',
  runtimeLock: 'buyer-runtime.lock',
  usage: 'channel-usage-v1.json',
} as const;
export function batchPoolPathsIn(environment: HomeEnvironment) {
  const legacy = batchSessionPathsIn(environment, 'buyer');
  return {
    directory: legacy.directory,
    state: join(legacy.directory, BATCH_POOL_FILES.state),
    lock: join(legacy.directory, BATCH_POOL_FILES.lock),
    runtimeLock: join(legacy.directory, BATCH_POOL_FILES.runtimeLock),
    legacy,
  };
}
export type BatchPoolPaths = ReturnType<typeof batchPoolPathsIn>;
export function batchPoolChannelPaths(paths: BatchPoolPaths, nodeId: string) {
  if (!/^[a-f0-9]+$/.test(nodeId)) throw new TypeError('Invalid session slot');
  const directory = join(paths.directory, BATCH_POOL_FILES.channels, nodeId);
  return {
    paymentRoot: paths.directory,
    directory,
    state: join(directory, BATCH_SESSION_FILES.state),
    lock: join(directory, BATCH_SESSION_FILES.lock),
    scan: join(directory, BATCH_SESSION_FILES.scan),
    usage: join(directory, BATCH_POOL_FILES.usage),
  };
}

export const BATCH_SELLER_FILES = {
  state: 'batch-sellers-v1.json',
  lock: 'batch-sellers.lock',
  children: 'batch-buyers',
  rentTotals: 'batch-sellers-rent-v1.json',
} as const;
export function batchSellerPathsIn(environment: HomeEnvironment) {
  const legacy = batchSessionPathsIn(environment, 'seller');
  return {
    directory: legacy.directory,
    children: join(legacy.directory, BATCH_SELLER_FILES.children),
    state: join(legacy.directory, BATCH_SELLER_FILES.state),
    lock: join(legacy.directory, BATCH_SELLER_FILES.lock),
    rentTotals: join(legacy.directory, BATCH_SELLER_FILES.rentTotals),
    legacy,
  };
}
export type BatchSellerPaths = ReturnType<typeof batchSellerPathsIn>;
export function batchSellerBuyerPaths(
  paths: BatchSellerPaths,
  buyerNodeId: string,
) {
  if (!/^[a-f0-9]{64}$/.test(buyerNodeId))
    throw new TypeError('Invalid session slot');
  const directory = join(paths.children, buyerNodeId);
  return {
    paymentRoot: paths.directory,
    directory,
    state: join(directory, BATCH_SESSION_FILES.state),
    lock: join(directory, BATCH_SESSION_FILES.lock),
    scan: join(directory, BATCH_SESSION_FILES.scan),
  };
}

const MERCHANT_JOURNAL = 'merchant-batches-v1.sqlite';
export function merchantSessionPathsIn(
  environment: HomeEnvironment,
  role: HomeRole,
) {
  const value = environment.GATEWAY_MERCHANT_HOME;
  if (!value || !isAbsolute(value))
    throw new TypeError('A dedicated merchant home is required');
  const root = resolve(value);
  const location = root.split(sep);
  if (
    root === parse(root).root ||
    location.includes(dirname(DEFAULT_HOMES.product)) ||
    location.includes(DEFAULT_HOMES.packaged) ||
    root === resolve(homeLayout(environment).root)
  )
    throw new TypeError('The merchant home must be isolated');
  const home = { [HOME_ENVIRONMENT.product]: root };
  const layout = homeLayout(home);
  const buyer = role === ROLE_DIRECTORIES.buyer;
  const paths = batchSessionPathsIn(home, role);
  return {
    home,
    root,
    paths,
    roleDirectory: layout.roles[role],
    otherDirectory: buyer ? layout.roles.seller : layout.roles.buyer,
    runtimeLock: buyer
      ? batchPoolPathsIn(home).runtimeLock
      : batchSellerPathsIn(home).lock,
    journalPath: join(paths.directory, MERCHANT_JOURNAL),
  };
}
