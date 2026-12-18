import {
  PrivateFileError,
  readPrivateFile,
} from '@gyblos/runtime/private-file';

import {
  SERVICE,
  SERVICE_ERRORS,
  SERVICE_RESERVED_PREFIXES,
  SERVICE_RESERVED_VARIABLES,
} from './constants';
import { ServiceError } from './service';

function reserved(name: string) {
  return (
    SERVICE_RESERVED_VARIABLES.some((variable) => variable === name) ||
    SERVICE_RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

export function parseEnvironmentFile(source: string) {
  // systemd continues a line, even a comment, after a trailing backslash and ends one at a carriage return.
  if (/[\\\r]/.test(source))
    throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
  const values: Record<string, string> = {};
  for (const line of source.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([\x21-\x7e]+)$/.exec(line);
    if (!match || /["'`$\\#;|<>&(){}~]/.test(match[2]!))
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
    if (reserved(match[1]!))
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_RESERVED);
    values[match[1]!] = match[2]!;
  }
  return values;
}

export async function readEnvironmentFile(path: string) {
  let text: string | undefined;
  try {
    // No symlink, owned by this account, mode 0600, bounded.
    text = await readPrivateFile(path, SERVICE.environmentMaxBytes);
  } catch (error) {
    if (error instanceof PrivateFileError)
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_UNREADABLE);
    throw error;
  }
  return text === undefined ? undefined : parseEnvironmentFile(text);
}
