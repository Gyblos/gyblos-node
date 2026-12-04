import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import {
  shutdownSignal,
  spawnChild,
  STOP_MESSAGE,
  stopChild,
} from '@gyblos/runtime/process';

import { acquireConnector } from './buyer-tunnel-artifact';
import { TUNNEL, TUNNEL_CODES } from './buyer-tunnel-constants';

export const CONNECTOR_WORKER = '--connector-worker';

async function metricsPort() {
  const server = createServer();
  server.listen(0, LOCALHOST);
  await once(server, 'listening');
  const address = server.address();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (!address || typeof address === 'string')
    throw new Error(TUNNEL_CODES.READY);
  return address.port;
}

export async function connectorWorker(
  acquire = acquireConnector,
  spawn = spawnChild,
) {
  if (!process.send || !process.connected) return 1;
  const parent = shutdownSignal();
  const abort = new AbortController();
  void parent.signalled.then(() => abort.abort());
  let child: ChildProcess | undefined;
  try {
    const token = process.env[TUNNEL.tokenEnvironment];
    if (!token) return 1;
    const file = await acquire(buyerTunnelLayout(process.env), abort.signal);
    const port = await metricsPort();
    abort.signal.throwIfAborted();
    const address = `${LOCALHOST}:${port}`;
    child = spawn(
      file,
      ['tunnel', '--no-autoupdate', '--metrics', address, 'run'],
      {
        env: {
          TUNNEL_TOKEN: token,
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
        },
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    let exited = false;
    child.once('error', () => {
      exited = true;
    });
    child.once('close', () => {
      exited = true;
    });
    let online = false;
    let deadline = performance.now() + TUNNEL.startupMs;
    while (
      !exited &&
      !abort.signal.aborted &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      let ready = false;
      try {
        const response = await fetch(`http://${address}/ready`, {
          redirect: 'error',
          signal: AbortSignal.any([
            abort.signal,
            AbortSignal.timeout(TUNNEL.sampleMs),
          ]),
        });
        ready = response.status === HTTP_STATUS.ok;
        await response.body?.cancel();
      } catch {
        ready = false;
      }
      if (ready !== online && process.connected) {
        online = ready;
        process.send({ ready }, () => {});
      }
      if (ready) deadline = performance.now() + TUNNEL.startupMs;
      if (performance.now() >= deadline) return 1;
      await delay(ready ? TUNNEL.sampleMs : TUNNEL.pollMs, undefined, {
        signal: abort.signal,
      }).catch(() => {});
    }
    return abort.signal.aborted ? 0 : 1;
  } catch {
    return 1;
  } finally {
    if (child) await stopChild(child).catch(() => {});
    parent.dispose();
  }
}

export function launchConnector(
  token: string,
  environment: NodeJS.ProcessEnv,
  readiness: (ready: boolean) => void,
) {
  const child = fork(process.argv[1]!, ['buyer', 'tunnel', CONNECTOR_WORKER], {
    env: { ...environment, [TUNNEL.tokenEnvironment]: token },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  });
  const exited = once(child, 'exit').then(
    () => true,
    () => true,
  );
  child.on('message', (message: unknown) => {
    if (
      message &&
      typeof message === 'object' &&
      'ready' in message &&
      typeof message.ready === 'boolean'
    )
      readiness(message.ready);
  });
  return {
    exited,
    async stop() {
      if (child.connected) child.send(STOP_MESSAGE, () => {});
      await exited;
    },
  };
}
