import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import {
  GATEWAY_ADDRESS_MODES,
  GATEWAY_DEFAULTS,
  GATEWAY_SHARING_NOTICE,
  GATEWAY_TUNNEL_NOTICE,
} from '@gyblos/buyer/gateway-constants';
import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import {
  buyerGatewayLayout,
  buyerTunnelLayout,
} from '@gyblos/config/home-gateway';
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
  CONNECTOR_WORKER,
  connectorWorker,
  launchConnector,
} from './buyer-tunnel-connector';
import {
  TUNNEL,
  TUNNEL_CODES,
  TUNNEL_COMMANDS,
} from './buyer-tunnel-constants';
import {
  httpsOrigin,
  readTunnelFile,
  readTunnelState,
  stopTunnel,
  type TunnelLayout,
} from './buyer-tunnel-state';

const HELP = `Usage: gyblos buyer tunnel start --public-url https://<hostname> [--port <port>] [--upstream-port <port>]
       gyblos buyer tunnel status [--json]
       gyblos buyer tunnel stop
${GATEWAY_SHARING_NOTICE}
Gyblos records and displays structural counts, spending per key and status flags. It never records prompts or responses.
${GATEWAY_TUNNEL_NOTICE}
`;

function port(raw: string | undefined, fallback: number) {
  if (raw === undefined) return fallback;
  if (
    !/^\d{1,5}$/.test(raw) ||
    Number(raw) < 1 ||
    Number(raw) > GATEWAY_DEFAULTS.maxPort
  )
    throw new Error(TUNNEL_CODES.OPTIONS);
  return Number(raw);
}

interface Options {
  publicUrl: string;
  port: number;
  upstreamPort: number;
}

async function credential(
  layout: TunnelLayout,
  environment: NodeJS.ProcessEnv,
) {
  const saved = await readTunnelFile(layout, layout.token, TUNNEL.maxToken);
  const token = environment[TUNNEL.tokenEnvironment] ?? saved;
  if (
    !token ||
    !/^[A-Za-z0-9+/_=-]+$/.test(token) ||
    token.length > TUNNEL.maxToken
  )
    throw new Error(TUNNEL_CODES.TOKEN);
  if (saved !== token)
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
  async function run() {
    let last = '';
    let updated = 0;
    while (!finished) {
      const snapshot = JSON.stringify(state);
      if (last !== snapshot || performance.now() - updated >= TUNNEL.sampleMs) {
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
    },
    stop() {
      state.draining = true;
      state.ready = false;
    },
    async finish() {
      finished = true;
      await done;
      if (failure) throw new Error(TUNNEL_CODES.STATE);
    },
  };
}

export async function superviseTunnel(
  options: Options,
  io: TunnelIo,
  launch = launchConnector,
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
  const log = createDiagnosticLog(
    buyerGatewayLayout(io.environment).diagnostics,
  );
  const diagnostic = createDiagnostics({
    component: 'buyer-tunnel',
    operation: 'supervise',
    phases: ['lifecycle'],
    codes: Object.values(TUNNEL_CODES),
    sink: log.write,
  }).start();
  let gateway: Awaited<ReturnType<typeof startBuyerGateway>> | undefined;
  let connector: ReturnType<typeof launchConnector> | undefined;
  const lifecycle = monitor(options, layout, instance, io);
  void shutdown.signalled.then(() => {
    lifecycle.stop();
  });
  let primaryFailure = false;
  try {
    const token = await credential(layout, io.environment);
    if (lifecycle.state.draining) return;
    gateway = await startBuyerGateway({
      environment: io.environment,
      port: options.port,
      upstreamPort: options.upstreamPort,
      addressMode: GATEWAY_ADDRESS_MODES.CLOUDFLARE,
      diagnosticSink: log.write,
    });
    if (lifecycle.state.draining) return;
    io.err(
      `${GATEWAY_SHARING_NOTICE}\nGyblos records only structural aggregates and flags.\n${GATEWAY_TUNNEL_NOTICE}\n`,
    );
    lifecycle.state.port = gateway.port;
    connector = launch(token, io.environment, lifecycle.readiness);
    let exited = false;
    void connector.exited.then(() => {
      exited = true;
    });
    while (!lifecycle.state.draining) {
      if (exited) throw new Error(TUNNEL_CODES.EXIT);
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
    await gateway?.close().catch(failed);
    await connector?.stop().catch(failed);
    await lifecycle.finish().catch(failed);
    await rm(layout.state, { force: true }).catch(failed);
    await rm(stopFile, { force: true }).catch(failed);
    await lock.release().catch(failed);
    shutdown.dispose();
    await log.close();
    if (cleanupFailed && !primaryFailure) throw new Error(TUNNEL_CODES.STOP);
  }
}

function tunnelCode(error: unknown) {
  return (
    Object.values(TUNNEL_CODES).find(
      (code) => error instanceof Error && error.message === code,
    ) ?? TUNNEL_CODES.STATE
  );
}

export async function main(args: readonly string[]) {
  if (args.length === 1 && args[0] === CONNECTOR_WORKER) {
    process.exitCode = await connectorWorker();
    return;
  }
  if (args.length === 1 && ['-h', '--help'].includes(args[0]!)) {
    process.stdout.write(HELP);
    return;
  }
  try {
    const [command, ...rest] = args;
    const { values } = parseArgs({
      args: rest,
      options: {
        'public-url': { type: 'string' },
        port: { type: 'string' },
        'upstream-port': { type: 'string' },
        json: { type: 'boolean' },
      },
    });
    const layout = buyerTunnelLayout(process.env);
    if (command === TUNNEL_COMMANDS.START && !values.json) {
      const publicUrl = httpsOrigin(values['public-url']);
      if (!publicUrl) throw new Error(TUNNEL_CODES.OPTIONS);
      await superviseTunnel(
        {
          publicUrl,
          port: port(values.port, GATEWAY_DEFAULTS.port),
          upstreamPort: port(
            values['upstream-port'],
            GATEWAY_DEFAULTS.upstreamPort,
          ),
        },
        {
          environment: process.env,
          out: (line) => process.stdout.write(line),
          err: (line) => process.stderr.write(line),
        },
      );
      return;
    }
    if (Object.keys(values).some((key) => key !== 'json'))
      throw new Error(TUNNEL_CODES.OPTIONS);
    if (command === TUNNEL_COMMANDS.STATUS) {
      const state = await readTunnelState(layout);
      if (state) {
        const { instance: _instance, ...report } = state;
        process.stdout.write(
          values.json
            ? JSON.stringify({ running: true, ...report }) + '\n'
            : `Connector ${state.ready ? 'ready' : 'starting or reconnecting'} · configured public URL ${state.publicUrl}\n`,
        );
      } else
        process.stdout.write(
          values.json ? '{"running":false}\n' : 'Tunnel stopped.\n',
        );
      return;
    }
    if (command === TUNNEL_COMMANDS.STOP && !values.json) {
      await stopTunnel(layout);
      process.stdout.write('Tunnel stopped.\n');
      return;
    }
    throw new Error(TUNNEL_CODES.OPTIONS);
  } catch (error) {
    process.stderr.write(tunnelCode(error) + '\n');
    process.exitCode = 1;
  }
}
