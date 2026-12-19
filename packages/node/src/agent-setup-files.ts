import { isUtf8 } from 'node:buffer';
import { constants } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';

import { FILE_MODES } from '@gyblos/config';
import { ensureOwnerControlledDirectory } from '@gyblos/runtime/private-file';
import { hasPrivateMode, WINDOWS } from '@gyblos/runtime/private-mode';
import { paymentPathsArePrivate } from '@gyblos/runtime/windows-acl';

import { AGENT_SETUP_CODES, AgentSetupError } from './agent-setup';

export async function agentDirectory(path: string) {
  await ensureOwnerControlledDirectory(path).catch(() => {
    throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
  });
}

export async function existing(path: string) {
  try {
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (WINDOWS
        ? !(await paymentPathsArePrivate([path]))
        : info.uid !== process.getuid?.())
    )
      throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
    const bytes = await readFile(path, {
      flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    });
    if (!isUtf8(bytes)) throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
    return bytes.toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function privateFile(path: string) {
  const info = await lstat(path).catch(() => undefined);
  return (
    !!info?.isFile() &&
    info.nlink === 1 &&
    (WINDOWS
      ? paymentPathsArePrivate([path])
      : hasPrivateMode(info, FILE_MODES.privateFile))
  );
}
