import { randomBytes } from 'node:crypto';
import { unlink } from 'node:fs/promises';

import { writePrivateFile } from '@gyblos/runtime/private-file';

import { SERVICE } from './constants';
import { pipeName } from './service-windows';

export interface ControlPipe {
  path: string;
  secret?: string;
}

export function newServicePipe() {
  const secret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
  return { secret, path: pipeName(secret) };
}

export function publishServicePipe(file: string, secret: string) {
  return writePrivateFile(file, `${secret}\n`, SERVICE.pipeSecretBytes * 2 + 1);
}

export async function retireServicePipe(file: string) {
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
