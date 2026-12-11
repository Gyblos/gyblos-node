import { randomBytes } from 'node:crypto';
import { lstat, readFile, unlink } from 'node:fs/promises';

import { HOME_ENVIRONMENT, homeLayout } from '@gyblos/config/home';
import {
  processLockLiveOwner,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { SERVICE } from './constants';
import { pipeName } from './service-windows';

const SECRET = new RegExp(`^[0-9a-f]{${SERVICE.pipeSecretBytes * 2}}$`);

const serviceFiles = (home: string) =>
  homeLayout({ [HOME_ENVIRONMENT.product]: home }).files;

async function servicePipeSecret(home: string) {
  const file = serviceFiles(home).servicePipe;
  try {
    const secret = (await readFile(file, 'utf8')).trim();
    return SECRET.test(secret) ? secret : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function servicePipe(home: string) {
  const secret = await servicePipeSecret(home);
  return secret ? pipeName(secret) : undefined;
}

async function supervisorLockOwner(home: string) {
  return processLockLiveOwner(serviceFiles(home).serviceLock).catch(
    () => undefined,
  );
}

async function serviceLockPresent(home: string) {
  try {
    await lstat(serviceFiles(home).serviceLock);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export type WindowsStopOptions = { trustMissingLockPipe?: boolean };

export async function trustedServicePipe(
  home: string,
  options: WindowsStopOptions = {},
) {
  const secret = await servicePipeSecret(home);
  if (!secret) return undefined;
  const owner = await supervisorLockOwner(home);
  if (owner) return owner.tag === secret ? pipeName(secret) : undefined;
  if (!options.trustMissingLockPipe || (await serviceLockPresent(home)))
    return undefined;
  return pipeName(secret);
}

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
