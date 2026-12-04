import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import { writePrivateFile } from '@gyblos/runtime/private-file';
import { shutdownSignal, spawnChild, stopChild } from '@gyblos/runtime/process';

import { acquireConnector } from './gateway-tunnel-artifact';
import {
  TUNNEL,
  TUNNEL_CODES,
  type TunnelCode,
} from './gateway-tunnel-constants';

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

function sendFailure(code: TunnelCode, cleanup = false) {
  if (process.connected)
    process.send?.(cleanup ? { cleanup: code } : { code }, () => {});
}

async function monitorReadiness(
  child: ChildProcess,
  address: string,
  signal: AbortSignal,
) {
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
    !signal.aborted &&
    child.exitCode === null &&
    child.signalCode === null
  ) {
    let ready = false;
    try {
      const response = await fetch(`http://${address}/ready`, {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(TUNNEL.sampleMs)]),
      });
      ready = response.status === HTTP_STATUS.ok;
      await response.body?.cancel();
    } catch {
      ready = false;
    }
    if (ready !== online && process.connected) {
      online = ready;
      process.send?.({ ready }, () => {});
    }
    if (ready) deadline = performance.now() + TUNNEL.startupMs;
    if (performance.now() >= deadline) throw new Error(TUNNEL_CODES.READY);
    await delay(ready ? TUNNEL.sampleMs : TUNNEL.pollMs, undefined, {
      signal: signal,
    }).catch(() => {});
  }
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
  let primary: TunnelCode = TUNNEL_CODES.TOKEN;
  try {
    const token = process.env[TUNNEL.tokenEnvironment];
    if (!token) throw new Error(primary);
    primary = TUNNEL_CODES.ACQUIRE;
    const layout = buyerTunnelLayout(process.env);
    const file = await acquire(layout, abort.signal);
    await writePrivateFile(layout.config, '{}\n', TUNNEL.maxState);
    primary = TUNNEL_CODES.READY;
    const port = await metricsPort();
    abort.signal.throwIfAborted();
    const address = `${LOCALHOST}:${port}`;
    child = spawn(
      file,
      [
        'tunnel',
        '--config',
        layout.config,
        '--no-autoupdate',
        '--loglevel',
        'error',
        '--metrics',
        address,
        'run',
      ],
      {
        env: {
          TUNNEL_TOKEN: token,
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
        },
        stdio:
          process.platform === 'win32'
            ? 'ignore'
            : ['ignore', 'ignore', 'ignore', TUNNEL.guardianListenerDescriptor],
        windowsHide: true,
      },
    );
    await monitorReadiness(child, address, abort.signal);
    if (!abort.signal.aborted) throw new Error(TUNNEL_CODES.EXIT);
    return 0;
  } catch (error) {
    if (abort.signal.aborted) return 0;
    sendFailure(
      error instanceof Error && error.message === TUNNEL_CODES.EXIT
        ? TUNNEL_CODES.EXIT
        : primary,
    );
    return 1;
  } finally {
    if (child)
      await stopChild(child).catch(() => sendFailure(TUNNEL_CODES.STOP, true));
    parent.dispose();
  }
}
