import { access } from 'node:fs/promises';

import {
  HOME_ENVIRONMENT,
  ROLE_DIRECTORIES,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config/home';
import {
  desktopNetworkPaths,
  desktopX402Paths,
} from '@gyblos/config/home-desktop';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { parseDesktopNetwork } from '../network-model';
import { DESKTOP_NETWORK, desktopNetworkName } from './model';

const exists = (path: string) =>
  access(path).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    },
  );

async function unsavedNetwork(profile: string): Promise<SolanaNetwork> {
  const devnetBuyer = await Promise.all([
    exists(
      rolePathIn(
        { [HOME_ENVIRONMENT.product]: profile },
        ROLE_DIRECTORIES.buyer,
        ROLE_FILES.buyerConfig,
      ),
    ),
    exists(desktopX402Paths(profile).state),
  ]);
  return devnetBuyer.includes(true)
    ? SOLANA_NETWORKS.DEVNET
    : SOLANA_NETWORKS.MAINNET;
}

export function desktopNetworkStore(profile: string) {
  const path = desktopNetworkPaths(profile).state;
  return {
    async read(): Promise<SolanaNetwork> {
      try {
        const text = await readPrivateFile(path, DESKTOP_NETWORK.MAX_BYTES);
        if (text === undefined) return await unsavedNetwork(profile);
        return parseDesktopNetwork(JSON.parse(text)) ?? SOLANA_NETWORKS.DEVNET;
      } catch {
        return SOLANA_NETWORKS.DEVNET;
      }
    },
    async write(network: SolanaNetwork) {
      if (!desktopNetworkName(network)) throw new Error('Invalid network');
      await writePrivateFile(
        path,
        JSON.stringify({ network }) + '\n',
        DESKTOP_NETWORK.MAX_BYTES,
      );
    },
  };
}
