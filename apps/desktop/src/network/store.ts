import { desktopNetworkPaths } from '@gyblos/config/home-desktop';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { parseDesktopNetwork } from '../network-model';
import { DESKTOP_NETWORK, desktopNetworkName } from './model';

export function desktopNetworkStore(profile: string) {
  const path = desktopNetworkPaths(profile).state;
  return {
    async read(): Promise<SolanaNetwork> {
      try {
        const text = await readPrivateFile(path, DESKTOP_NETWORK.MAX_BYTES);
        const value: unknown = text === undefined ? null : JSON.parse(text);
        return parseDesktopNetwork(value) ?? SOLANA_NETWORKS.MAINNET;
      } catch {
        return SOLANA_NETWORKS.MAINNET;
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
