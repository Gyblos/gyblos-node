import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LOCALHOST } from '@gyblos/config';

import { CLI_E2E_PORTS } from './cli-e2e-constants';

const LOCKS = join(tmpdir(), CLI_E2E_PORTS.lockDirectory);

function errorCode(error: unknown) {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

async function tcpBindable(port: number) {
  const server = createServer();
  const bound = await new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, LOCALHOST, () => resolve(true));
  });
  if (bound)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  return bound;
}

async function udpBindable(port: number) {
  const socket = createSocket('udp4');
  const bound = await new Promise<boolean>((resolve) => {
    socket.once('error', () => resolve(false));
    socket.bind(port, LOCALHOST, () => resolve(true));
  });
  if (bound) await new Promise<void>((resolve) => socket.close(resolve));
  return bound;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
}

export async function cliE2eLock(path: string) {
  try {
    await writeFile(path, String(process.pid), { flag: 'wx' });
    return true;
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    const owner = Number(await readFile(path, 'utf8').catch(() => ''));
    if (Number.isSafeInteger(owner) && owner > 0 && !alive(owner))
      await rm(path, { force: true });
    return false;
  }
}

export function cliE2ePorts() {
  const held: string[] = [];
  return {
    async reserve() {
      await mkdir(LOCKS, { recursive: true });
      for (let attempt = 0; attempt < CLI_E2E_PORTS.attempts; attempt++) {
        const port = CLI_E2E_PORTS.floor + randomInt(CLI_E2E_PORTS.span);
        const path = join(LOCKS, String(port));
        if (!(await cliE2eLock(path))) continue;
        if ((await tcpBindable(port)) && (await udpBindable(port))) {
          held.push(path);
          return port;
        }
        await rm(path, { force: true });
      }
      throw new Error('No free CLI E2E port.');
    },
    async release() {
      for (const path of held.splice(0)) await rm(path, { force: true });
    },
  };
}
