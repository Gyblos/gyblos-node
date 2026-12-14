import { join } from 'node:path';

import { CONFIG_PATH_ERROR } from './constants';
import { ROLE_FILES, rolePathIn, type HomeEnvironment } from './home';
import { SOLANA_NETWORKS, type SolanaNetwork } from './network';

export const DESKTOP_WALLET_LIBRARY = {
  DIRECTORY: 'wallet-library-v1',
  LOCK: 'wallet-library.lock',
  RECLAIM: 'wallet-library.lock.reclaim',
  LOCK_OWNER: 'owner.pid',
  ACTIVE: 'active.enc',
  PENDING: 'active.pending',
  STAGING: 'staging',
  RETIRED: 'retired',
} as const;
export class ConfigPathError extends Error {
  readonly code = CONFIG_PATH_ERROR.INVALID_WALLET_LIBRARY_ADDRESS;
  constructor() {
    super('Invalid wallet library address.');
    this.name = 'ConfigPathError';
  }
}
export function desktopWalletLibraryPaths(root: string, address?: string) {
  if (address !== undefined && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))
    throw new ConfigPathError();
  const directory = join(root, DESKTOP_WALLET_LIBRARY.DIRECTORY);
  return {
    directory,
    lock: join(root, DESKTOP_WALLET_LIBRARY.LOCK),
    lockOwner: join(
      root,
      DESKTOP_WALLET_LIBRARY.LOCK,
      DESKTOP_WALLET_LIBRARY.LOCK_OWNER,
    ),
    reclaim: join(root, DESKTOP_WALLET_LIBRARY.RECLAIM),
    reclaimOwner: join(
      root,
      DESKTOP_WALLET_LIBRARY.RECLAIM,
      DESKTOP_WALLET_LIBRARY.LOCK_OWNER,
    ),
    active: join(directory, DESKTOP_WALLET_LIBRARY.ACTIVE),
    pending: join(directory, DESKTOP_WALLET_LIBRARY.PENDING),
    identityRoot: address === undefined ? root : join(directory, address),
  };
}
export function desktopWalletLibraryTemporary(
  path: string,
  kind:
    | typeof DESKTOP_WALLET_LIBRARY.STAGING
    | typeof DESKTOP_WALLET_LIBRARY.RETIRED,
  id: string,
) {
  return `${path}.${kind}-${id}`;
}
const RESERVED_TEMPORARY_PREFIXES = [
  DESKTOP_WALLET_LIBRARY.LOCK,
  DESKTOP_WALLET_LIBRARY.RECLAIM,
].flatMap((base) =>
  [DESKTOP_WALLET_LIBRARY.STAGING, DESKTOP_WALLET_LIBRARY.RETIRED].map(
    (kind) => `${base}.${kind}-`,
  ),
);
const TEMPORARY_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function isDesktopWalletLibraryReservedEntry(name: string) {
  return (
    name === DESKTOP_WALLET_LIBRARY.LOCK ||
    name === DESKTOP_WALLET_LIBRARY.RECLAIM ||
    RESERVED_TEMPORARY_PREFIXES.some(
      (prefix) =>
        name.startsWith(prefix) && TEMPORARY_ID.test(name.slice(prefix.length)),
    )
  );
}

export const DESKTOP_CHAT_FILES = {
  directory: 'conversations',
  state: 'conversations-v1.json',
  pins: 'pinned-conversations.json',
  lock: 'conversations-v1.lock',
} as const;
export function desktopChatPaths(profile: string) {
  const directory = join(profile, DESKTOP_CHAT_FILES.directory);
  return {
    directory,
    state: join(directory, DESKTOP_CHAT_FILES.state),
    pins: join(directory, DESKTOP_CHAT_FILES.pins),
    lock: join(directory, DESKTOP_CHAT_FILES.lock),
  };
}
export function desktopX402Paths(profile: string) {
  return {
    state: join(profile, 'desktop-x402-v1.json'),
    lock: join(profile, 'desktop-x402-v1.lock'),
  };
}

export const DESKTOP_NETWORK_FILES = {
  state: 'desktop-network-v1.json',
  mainnetProfile: 'mainnet',
} as const;
export function desktopNetworkPaths(profile: string) {
  return { state: join(profile, DESKTOP_NETWORK_FILES.state) };
}
export function desktopNetworkProfile(profile: string, network: SolanaNetwork) {
  return network === SOLANA_NETWORKS.MAINNET
    ? join(profile, DESKTOP_NETWORK_FILES.mainnetProfile)
    : profile;
}

export const DESKTOP_ONBOARDING_FILES = {
  state: 'desktop-onboarding-v1.json',
} as const;
export function desktopOnboardingPaths(profile: string) {
  return { state: join(profile, DESKTOP_ONBOARDING_FILES.state) };
}

export const DESKTOP_RECOVERY_FILES = {
  state: 'desktop-recovery-v1.json',
} as const;
export function desktopRecoveryPaths(profile: string) {
  return { state: join(profile, DESKTOP_RECOVERY_FILES.state) };
}
export function desktopOpeningPaths(environment: HomeEnvironment) {
  const directory = rolePathIn(environment, 'buyer', ROLE_FILES.payments);
  return {
    directory,
    state: join(directory, 'desktop-opening-v1.json'),
    lock: join(directory, 'desktop-opening.lock'),
  };
}

export const DESKTOP_AGENT_FILES = {
  directory: 'agent-keys',
  keySuffix: '.key',
  claudeSettings: 'claude-code.json',
} as const;
export function desktopAgentPaths(profile: string) {
  const directory = join(profile, DESKTOP_AGENT_FILES.directory);
  return {
    directory,
    claudeSettings: join(profile, DESKTOP_AGENT_FILES.claudeSettings),
    key: (tool: string, id: string) =>
      join(directory, `${tool}-${id}${DESKTOP_AGENT_FILES.keySuffix}`),
    stored: (id: string) =>
      join(directory, `${id}${DESKTOP_AGENT_FILES.keySuffix}`),
  };
}
