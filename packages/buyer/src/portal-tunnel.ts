import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import {
  buyerPortalLayout,
  buyerTunnelLayout,
} from '@gyblos/config/home-portal';
import { PORTAL_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';
import {
  createDiagnosticLog,
  createDiagnostics,
} from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  writePrivateFile,
} from '@gyblos/runtime/private-file';
import { shutdownSignal } from '@gyblos/runtime/process';

import {
  TUNNEL,
  TUNNEL_CODES,
  type TunnelCode,
} from './portal-tunnel-constants';
import { readTunnelFile, type TunnelLayout } from './portal-tunnel-state';
import {
  PORTAL_ADDRESS_MODES,
  PORTAL_SHARING_NOTICE,
  PORTAL_STARTUP_CODES,
  PORTAL_TUNNEL_NOTICE,
} from './portal/constants';
import { startBuyerPortal } from './portal/startup';

type ConnectorLauncher = (
  token: string,
  environment: NodeJS.ProcessEnv,
  readiness: (ready: boolean) => void,
  listenerDescriptor: number | undefined,
) => { exited: Promise<TunnelCode>; stop(): Promise<void> };

interface Options {
  publicUrl: string;
  port: number;
  upstreamPort: number;
}

export async function tunnelCredential(
  layout: TunnelLayout,
  environment: NodeJS.ProcessEnv,
  retention: { persist: boolean },
) {
  const saved = await readTunnelFile(layout, layout.token, TUNNEL.maxToken);
  if (!retention.persist && saved !== undefined)
    await rm(layout.token, { force: true });
  const token =
    environment[TUNNEL.tokenEnvironment] ??
    (retention.persist ? saved : undefined);
  if (
    !token ||
    !PORTAL_TUNNEL_SIDECAR.TOKEN_PATTERN.test(token) ||
    token.length > TUNNEL.maxToken
  )
    throw new Error(TUNNEL_CODES.TOKEN);
  if (retention.persist && saved !== token)
    await writePrivateFile(layout.token, token, TUNNEL.maxToken);
  return token;
}

interface TunnelIo {
  environment: NodeJS.ProcessEnv;
  out: (text: string) => void;
  err: (text: string) => void;
}

function monitor(
  options: Options,
  layout: TunnelLayout,
  instance: string,
  io: TunnelIo,
) {
  const state = {
    instance,
    pid: process.pid,
    provider: TUNNEL.provider,
    ...options,
    startedAt: Date.now(),
    ready: false,
    draining: false,
  };
  const stopFile = layout.stopRequest(instance);
  let finished = false;
  let failure = false;
  let previouslyReady = false;
  let previous: string | undefined;
  async function run() {
    previous = await readTunnelFile(layout, layout.state, TUNNEL.maxState);
    let last = '';
    let updated = 0;
    while (!finished) {
      const snapshot = JSON.stringify(state);
      const heartbeat =
        state.ready || state.draining ? TUNNEL.sampleMs : TUNNEL.pollMs;
      if (last !== snapshot || performance.now() - updated >= heartbeat) {
        await writePrivateFile(
          layout.state,
          JSON.stringify({ ...state, updatedAt: Date.now() }),
          TUNNEL.maxState,
        );
        last = snapshot;
        updated = performance.now();
      }
      if (
        !state.draining &&
        (await readTunnelFile(layout, stopFile, TUNNEL.maxState)) === instance
      )
        state.draining = true;
      await delay(TUNNEL.pollMs);
    }
  }
  const done = run().catch(() => {
    failure = true;
    state.draining = true;
  });
  return {
    state,
    readiness(ready: boolean) {
      if (ready && !state.ready && !state.draining)
        io.out(
          'Cloudflare connector ready. Use tunnel status to inspect the configured address.\n',
        );
      state.ready = ready && !state.draining;
      previouslyReady ||= state.ready;
    },
    stop() {
      state.draining = true;
      state.ready = false;
    },
    async finish(completed: boolean, confirmed: boolean) {
      finished = true;
      await done;
      if (failure) throw new Error(TUNNEL_CODES.STATE);
      if (!confirmed) return;
      if ((!completed || !previouslyReady) && previous !== undefined)
        await writePrivateFile(layout.state, previous, TUNNEL.maxState);
      else await rm(layout.state, { force: true });
    },
  };
}

export function tunnelDiagnostics(environment: NodeJS.ProcessEnv) {
  const log = createDiagnosticLog(buyerPortalLayout(environment).diagnostics);
  const diagnostic = createDiagnostics({
    component: 'buyer-tunnel',
    operation: 'supervise',
    phases: ['lifecycle'],
    codes: [
      ...Object.values(TUNNEL_CODES),
      ...Object.values(PORTAL_STARTUP_CODES),
    ],
    sink: log.write,
  }).start();
  return { log, diagnostic };
}

export async function superviseTunnel(
  options: Options,
  io: TunnelIo,
  launch: ConnectorLauncher,
) {
  const layout = buyerTunnelLayout(io.environment);
  await ensurePrivatePaymentPaths({
    directory: layout.root,
    lock: layout.lock,
    state: layout.token,
    scan: layout.state,
  });
  const lock = await acquireProcessLock(layout.lock);
  const instance = randomUUID();
  const stopFile = layout.stopRequest(instance);
  const shutdown = shutdownSignal();
  const { log, diagnostic } = tunnelDiagnostics(io.environment);
  let portal: Awaited<ReturnType<typeof startBuyerPortal>> | undefined;
  let connector: ReturnType<ConnectorLauncher> | undefined;
  const lifecycle = monitor(options, layout, instance, io);
  void shutdown.signalled.then(() => {
    lifecycle.stop();
  });
  let primaryFailure = false;
  try {
    const token = await tunnelCredential(layout, io.environment, {
      persist: true,
    });
    if (lifecycle.state.draining) return;
    portal = await startBuyerPortal({
      environment: io.environment,
      port: options.port,
      upstreamPort: options.upstreamPort,
      addressMode: PORTAL_ADDRESS_MODES.CLOUDFLARE,
      diagnosticSink: log.write,
    });
    if (lifecycle.state.draining) return;
    io.err(
      `${PORTAL_SHARING_NOTICE}\nGyblos records only structural aggregates and flags.\n${PORTAL_TUNNEL_NOTICE}\n`,
    );
    lifecycle.state.port = portal.port;
    const descriptor = portal.listenerDescriptor();
    connector = launch(token, io.environment, lifecycle.readiness, descriptor);
    let exited: TunnelCode | undefined;
    void connector.exited.then((code) => {
      exited = code;
    });
    while (!lifecycle.state.draining) {
      if (exited) throw new Error(exited);
      await delay(TUNNEL.pollMs);
    }
  } catch (error) {
    primaryFailure = true;
    diagnostic.report({ phase: 'lifecycle', code: tunnelCode(error) });
    throw error;
  } finally {
    let cleanupFailed = false;
    const failed = () => {
      cleanupFailed = true;
      diagnostic.report({ phase: 'lifecycle', code: TUNNEL_CODES.STOP });
    };
    lifecycle.stop();
    await portal?.drain().catch(failed);
    let connectorStopped = true;
    await connector?.stop().catch(() => {
      connectorStopped = false;
      failed();
    });
    await portal?.close().catch(failed);
    await lifecycle.finish(!primaryFailure, connectorStopped).catch(failed);
    await rm(stopFile, { force: true }).catch(failed);
    await lock.release().catch(failed);
    shutdown.dispose();
    await log.close();
    if (cleanupFailed && !primaryFailure) throw new Error(TUNNEL_CODES.STOP);
  }
}

export function tunnelCode(error: unknown) {
  return (
    [
      ...Object.values(TUNNEL_CODES),
      ...Object.values(PORTAL_STARTUP_CODES),
    ].find((code) => error instanceof Error && error.message === code) ??
    TUNNEL_CODES.STATE
  );
}
