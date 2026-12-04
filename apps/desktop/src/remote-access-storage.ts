import { desktopRemoteAccessPaths } from '@gyblos/config/home-desktop';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import {
  parseRemoteAccessToken,
  parseRemotePublicUrl,
  REMOTE_ACCESS,
} from './remote-access-model';

const REMOTE_ACCESS_FILE_OVERHEAD = 128;
const MAX_REMOTE_ACCESS_FILE =
  REMOTE_ACCESS.MAX_PUBLIC_URL +
  REMOTE_ACCESS.MAX_TOKEN +
  REMOTE_ACCESS_FILE_OVERHEAD;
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
      const token =
        value && typeof value === 'object' && 'token' in value
          ? parseRemoteAccessToken(value.token)
          : undefined;
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'publicUrl,token,version' ||
        !('version' in value) ||
        value.version !== 1 ||
        !publicUrl ||
        !token
      )
        throw new Error('Invalid remote access configuration');
      return { publicUrl, token };
    },
    async write(setup: { publicUrl: string; token: string }) {
      if (
        !parseRemotePublicUrl(setup.publicUrl) ||
        !parseRemoteAccessToken(setup.token)
      )
        throw new Error('Invalid remote access configuration');
      await writePrivateFile(
        paths.state,
        JSON.stringify({ version: 1, ...setup }),
        MAX_REMOTE_ACCESS_FILE,
      );
    },
  };
}
