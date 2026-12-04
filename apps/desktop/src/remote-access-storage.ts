import { desktopRemoteAccessPaths } from '@gyblos/config/home-desktop';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { parseRemotePublicUrl, REMOTE_ACCESS } from './remote-access-model';

const MAX_REMOTE_ACCESS_FILE = 4096;
export function remoteAccessStore(profile: string) {
  const paths = desktopRemoteAccessPaths(profile);
  return {
    async read() {
      const raw = await readPrivateFile(paths.state, MAX_REMOTE_ACCESS_FILE);
      if (raw === undefined) return undefined;
      const value: unknown = JSON.parse(raw);
      const publicUrl =
        value && typeof value === 'object' && 'publicUrl' in value
          ? parseRemotePublicUrl(value.publicUrl)
          : undefined;
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'publicUrl,version' ||
        !('version' in value) ||
        value.version !== 1 ||
        !('publicUrl' in value) ||
        !publicUrl
      )
        throw new Error('Invalid remote access configuration');
      return publicUrl;
    },
    async write(publicUrl: string) {
      if (!parseRemotePublicUrl(publicUrl))
        throw new Error('Invalid remote access configuration');
      await writePrivateFile(
        paths.state,
        JSON.stringify({ version: 1, publicUrl }),
        MAX_REMOTE_ACCESS_FILE,
      );
    },
  };
}
