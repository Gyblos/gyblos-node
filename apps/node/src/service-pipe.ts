import { randomBytes } from 'node:crypto';
import { lstat, unlink } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

import { HOME_ENVIRONMENT, homeLayout } from '@gyblos/config/home';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';
import {
  PrivateFileError,
  processLockLiveOwner,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { SERVICE } from './constants';
import { windowsTaskState, type WindowsTaskState } from './service-restart';
import { pipeName, taskName } from './service-windows';

const SECRET = new RegExp(`^([0-9a-f]{${SERVICE.pipeSecretBytes * 2}})\\n$`);

const serviceFiles = (home: string) =>
  homeLayout({ [HOME_ENVIRONMENT.product]: home }).files;

async function servicePipeSecret(home: string) {
  try {
    const text = await readPrivateFile(
      serviceFiles(home).servicePipe,
      SERVICE.pipeSecretBytes * 2 + 1,
    );
    return SECRET.exec(text ?? '')?.[1];
  } catch (error) {
    if (error instanceof PrivateFileError) return undefined;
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

async function marked(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

async function serviceLockPresent(home: string) {
  const lock = serviceFiles(home).serviceLock;
  return (
    (await marked(lock)) || (await marked(`${lock}${PROCESS_LOCK.guardSuffix}`))
  );
}

export type WindowsStopOptions = { trustMissingLockPipe?: boolean };

async function trustedServicePipe(
  home: string,
  options: WindowsStopOptions = {},
) {
  const pipe = await servicePipe(home);
  if (!pipe) return undefined;
  const secret = pipe.slice(SERVICE.pipePrefix.length);
  const owner = await supervisorLockOwner(home);
  if (owner)
    return owner.tag === secret
      ? { pipe: pipeName(secret), current: true }
      : undefined;
  if (!options.trustMissingLockPipe || (await serviceLockPresent(home)))
    return undefined;
  return { pipe: pipeName(secret), current: false };
}

const STOP_TIMEOUT = 'the seller did not stop in time';

function connectPipe(pipe: string, timeoutMs: number) {
  return new Promise<Socket>((done, fail) => {
    const socket = connect(pipe);
    let connected = false;
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error(STOP_TIMEOUT));
    }, timeoutMs);
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (!connected) {
        clearTimeout(timer);
        fail(error);
      }
    });
    socket.on('connect', () => {
      connected = true;
      clearTimeout(timer);
      done(socket);
    });
  });
}

async function connectControlPipe(pipe: string, deadline?: number) {
  const started = performance.now();
  let lastError: unknown;
  for (;;) {
    const limit = Math.min(
      started + SERVICE.pipeConnectRetryMs,
      deadline ?? Number.POSITIVE_INFINITY,
    );
    const remaining = limit - performance.now();
    if (remaining <= 0) {
      if (lastError) throw lastError;
      throw new Error(STOP_TIMEOUT);
    }
    try {
      return await connectPipe(pipe, Math.max(1, remaining));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      lastError = error;
      const wait = Math.min(
        SERVICE.pipeConnectRetryDelayMs,
        limit - performance.now(),
      );
      if (wait <= 0) throw error;
      await delay(wait);
    }
  }
}

export async function requestStop(
  pipe: string,
  timeoutMs = (SERVICE.stopTimeoutSeconds + SERVICE.restartSeconds) *
    SERVICE.secondMs,
  confirm = true,
) {
  const deadline = performance.now() + timeoutMs;
  let socket: Socket;
  try {
    socket = await connectControlPipe(pipe, deadline);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const remaining = deadline - performance.now();
  if (remaining <= 0) {
    socket.destroy();
    throw new Error(STOP_TIMEOUT);
  }
  return new Promise<boolean>((done, fail) => {
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error(STOP_TIMEOUT));
    }, remaining);
    socket.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      fail(error);
    });
    socket.write(`${SERVICE.stopRequest}\n`);
    let response = '';
    let oversized = false;
    socket.on('data', (chunk: Buffer) => {
      response += chunk.toString('utf8');
      if (Buffer.byteLength(response) > SERVICE.controlResponseMaxBytes) {
        oversized = true;
        socket.destroy();
        return;
      }
      if (confirm && response.trim() === SERVICE.stopResponse) {
        clearTimeout(timer);
        socket.end();
        done(true);
      }
    });
    socket.on('close', (failed) => {
      clearTimeout(timer);
      if (failed || oversized) {
        fail(new Error(STOP_TIMEOUT));
        return;
      }
      if (!confirm || response.trim() === SERVICE.stopResponse) done(true);
      else fail(new Error(STOP_TIMEOUT));
    });
    socket.resume();
  });
}

export async function stopWindowsService(
  home: string,
  options: WindowsStopOptions = {},
) {
  const control = await trustedServicePipe(home, options);
  return control
    ? requestStop(control.pipe, undefined, control.current)
    : false;
}

const answers = async (pipe: string) => {
  const socket = await connectControlPipe(pipe);
  socket.destroy();
  return true;
};

export async function windowsServiceRunning(
  home: string,
  options: {
    taskState?: (task: string) => Promise<WindowsTaskState>;
  } = {},
) {
  try {
    const control = await trustedServicePipe(home);
    if (control) return await answers(control.pipe);
    if (!(await servicePipe(home))) return false;
    const state = await (options.taskState ?? windowsTaskState)(
      taskName(homedir()),
    ).catch(() => undefined);
    if (state !== SERVICE.taskStates.running) return false;
    const legacy = await trustedServicePipe(home, {
      trustMissingLockPipe: true,
    });
    return legacy ? await answers(legacy.pipe) : false;
  } catch {
    return false;
  }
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
