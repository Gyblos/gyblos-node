import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';

import {
  GATEWAY_ADDRESS_MODES,
  GATEWAY_COMMANDS,
  GATEWAY_DEFAULTS,
  GATEWAY_EXPOSURE_MODE,
  GATEWAY_SHARING_NOTICE,
  GATEWAY_STARTUP_CODES,
  type GatewayCommand,
  type GatewayStartupCode,
} from '@gyblos/buyer/gateway-constants';
import { gatewayExposure } from '@gyblos/buyer/gateway-exposure';
import {
  BuyerGatewayStartupError,
  startBuyerGateway,
} from '@gyblos/buyer/gateway-startup';
import { buyerGatewayStatus } from '@gyblos/buyer/gateway-status';
import { LOCALHOST } from '@gyblos/config';
import { homeLayout } from '@gyblos/config/home';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import { shutdownSignal } from '@gyblos/runtime';
import { createDiagnosticLog } from '@gyblos/runtime/diagnostics';

import { BUYER_GATEWAY_SERVICE } from './buyer-gateway-service-constants';
import type { ServiceSystem } from './cli-service';
import { SERVICE_COMMANDS, SERVICE_STATES } from './constants';
import { ServiceError } from './service';
import {
  defaultStatusSystem,
  serviceState,
  type StatusSystem,
} from './status-system';

interface Output {
  writableNeedDrain?: boolean;
  write(text: string): unknown;
}
export interface GatewayCliIo {
  service?: ServiceSystem;
  status?: StatusSystem;
  out: Output;
  err: Output;
  environment: Readonly<Record<string, string | undefined>>;
}
type Shutdown = (
  force: () => void,
  repeatIpc?: boolean,
) => {
  signalled: Promise<void>;
  dispose(): void;
};

const USAGE = `Usage: gyblos buyer gateway ${GATEWAY_COMMANDS.START} [--port <port>] [--upstream-port <port>] [--client-address-mode forwarded|cloudflare] [--json]
       gyblos buyer gateway ${GATEWAY_COMMANDS.STATUS} [--json]
       gyblos buyer gateway service install|restart|uninstall [--dry-run]
`;

const HINTS: Readonly<Record<GatewayStartupCode, string>> = {
  [GATEWAY_STARTUP_CODES.OPTIONS]:
    'check the command and its flags; ports are numbers from 1 to 65535 (gyblos buyer gateway --help)',
  [GATEWAY_STARTUP_CODES.STATE]:
    'the gateway state in the Gyblos home (buyer-gateway/) is unreadable or not private to this user',
  [GATEWAY_STARTUP_CODES.RUNNING]:
    'another gateway is running for this Gyblos home; stop it first',
  [GATEWAY_STARTUP_CODES.UPSTREAM_ABSENT]: `no buyer answers on the upstream port; start \`gyblos buyer start\` first, or pass --upstream-port ${GATEWAY_DEFAULTS.desktopUpstreamPort} for the desktop app's buyer`,
  [GATEWAY_STARTUP_CODES.UPSTREAM_UNVERIFIED]:
    'the upstream did not demand an API key; the gateway only fronts a buyer that requires one (`gyblos buyer start` or the desktop app), never `gyblos buyer free`',
  [GATEWAY_STARTUP_CODES.PORT_IN_USE]:
    'the gateway port is in use; stop the process using it or pass --port',
  [GATEWAY_STARTUP_CODES.UNKNOWN]: 'unexpected startup failure',
  [GATEWAY_STARTUP_CODES.STOP]:
    'the gateway stopped but could not remove its state or lock in the Gyblos home (buyer-gateway/)',
};

const EXIT = { ok: 0, failure: 1 } as const;
const PORT_TEXT = /^\d{1,5}$/;

const isGatewayCommand = (value: string | undefined): value is GatewayCommand =>
  Object.values<string | undefined>(GATEWAY_COMMANDS).includes(value);

function startupCode(error: unknown) {
  if (error instanceof ServiceError) return error;
  return error instanceof BuyerGatewayStartupError
    ? error.code
    : GATEWAY_STARTUP_CODES.UNKNOWN;
}

function fail(
  io: GatewayCliIo,
  json: boolean,
  failure: GatewayStartupCode | ServiceError,
) {
  const code = failure instanceof ServiceError ? failure.code : failure;
  const hint =
    failure instanceof ServiceError
      ? 'check the contents, ownership and permissions of buyer-gateway.env in the Gyblos home'
      : HINTS[failure];
  if (json) io.out.write(`${JSON.stringify({ ok: false, code })}\n`);
  io.err.write(`${code}: ${hint}\n`);
  return EXIT.failure;
}

function parseFlags(args: readonly string[]) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      'service-environment': { type: 'boolean' },
      port: { type: 'string' },
      'client-address-mode': { type: 'string' },
      'upstream-port': { type: 'string' },
      json: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  });
  const port = (text: string | undefined) => {
    if (text === undefined) return undefined;
    if (!PORT_TEXT.test(text))
      throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.OPTIONS);
    return Number(text);
  };
  const mode = values['client-address-mode'];
  if (
    mode !== undefined &&
    mode !== GATEWAY_ADDRESS_MODES.FORWARDED &&
    mode !== GATEWAY_ADDRESS_MODES.CLOUDFLARE
  )
    throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.OPTIONS);
  return {
    managed: values['service-environment'] === true,
    addressMode: mode,
    json: values.json === true,
    port: port(values.port),
    upstreamPort: port(values['upstream-port']),
  };
}

function configuredExposure(environment: GatewayCliIo['environment']) {
  const linux = process.platform === 'linux';
  return gatewayExposure({
    listenHost: LOCALHOST,
    facts: {
      platform: process.platform,
      systemd:
        linux &&
        (Boolean(environment.INVOCATION_ID) ||
          existsSync('/run/systemd/system')),
      container:
        linux &&
        (Boolean(environment.KUBERNETES_SERVICE_HOST) ||
          existsSync('/.dockerenv')),
    },
  });
}

async function start(
  flags: ReturnType<typeof parseFlags>,
  io: GatewayCliIo,
  shutdown: Shutdown,
) {
  const log = createDiagnosticLog(
    buyerGatewayLayout(io.environment).diagnostics,
  );
  let gateway: Awaited<ReturnType<typeof startBuyerGateway>>;
  try {
    const settings = flags.managed
      ? await (
          await import('./buyer-gateway-service')
        ).managedGatewaySettings(
          homeLayout(io.environment).files.gatewayEnvironment,
        )
      : flags;
    gateway = await startBuyerGateway({
      environment: io.environment,
      port: settings.port,
      addressMode: settings.addressMode,
      diagnosticSink: log.write,
      operatorLine: (line) => {
        if (!io.err.writableNeedDrain) io.err.write(line + '\n');
      },
      upstreamPort: settings.upstreamPort,
    });
  } catch (error) {
    await log.close();
    return fail(io, flags.json, startupCode(error));
  }
  const stopping = shutdown(gateway.force, !flags.managed);
  const exposure = configuredExposure(io.environment);
  if (exposure.mode !== GATEWAY_EXPOSURE_MODE.LOCAL)
    for (const reason of exposure.reasons) io.err.write(reason + '\n');
  io.err.write(`${GATEWAY_SHARING_NOTICE}\n`);
  io.out.write(
    flags.json
      ? `${JSON.stringify({ ok: true, url: gateway.url, upstreamPort: gateway.upstreamPort, sharing: GATEWAY_SHARING_NOTICE })}\n`
      : `Buyer gateway listening on ${gateway.url} (upstream buyer port ${gateway.upstreamPort}); Ctrl-C stops it\n`,
  );
  try {
    await stopping.signalled;
    await gateway.close();
    return EXIT.ok;
  } catch {
    io.err.write(
      `${GATEWAY_STARTUP_CODES.STOP}: ${HINTS[GATEWAY_STARTUP_CODES.STOP]}\n`,
    );
    return EXIT.failure;
  } finally {
    stopping.dispose();
    await log.close();
  }
}

async function status(flags: ReturnType<typeof parseFlags>, io: GatewayCliIo) {
  let current: Awaited<ReturnType<typeof buyerGatewayStatus>>;
  try {
    current = await buyerGatewayStatus(io.environment);
  } catch (error) {
    return fail(io, flags.json, startupCode(error));
  }
  const manager = await serviceState(
    io.status ?? defaultStatusSystem(),
    io.environment,
    BUYER_GATEWAY_SERVICE,
  );
  const service =
    manager === SERVICE_STATES.NOT_INSTALLED ? undefined : manager;
  const exposure = configuredExposure(io.environment);
  if (flags.json)
    io.out.write(`${JSON.stringify({ ...current, service, exposure })}\n`);
  else if (current.running === null)
    io.out.write('Buyer gateway: activity unknown (private status is stale)\n');
  else if (!current.running) io.out.write('Buyer gateway: not running\n');
  else
    io.out.write(
      `Buyer gateway: running on port ${current.port} (${current.draining ? 'draining' : current.ready ? 'ready' : 'upstream unavailable'}), upstream buyer port ${current.upstreamPort}${current.inFlight === undefined ? '' : ', in flight: ' + current.inFlight}${current.unidentified ? ' (requests with no usable client address)' : ''}\n`,
    );
  if (!flags.json && current.running === true && current.keys)
    for (const [prefix, key] of Object.entries(current.keys))
      io.out.write(
        `Key ${prefix}: accepted ${key.accepted}, buyer refusals ${key.buyerRefusals}, gateway refusals ${key.gatewayRefusals}, rate refusals ${key.rateRefusals}, concurrency refusals ${key.concurrencyRefusals}, peak in flight ${key.peakInFlight}, first seen ${new Date(key.firstSeen).toISOString()}, last seen ${new Date(key.lastSeen).toISOString()}\n`,
      );
  if (!flags.json && service) io.out.write(`Gateway service: ${service}\n`);
  if (!flags.json) {
    const reachable =
      exposure.reachableFromInternet === null
        ? 'unknown'
        : exposure.reachableFromInternet
          ? 'yes'
          : 'no';
    io.out.write(
      `Exposure: ${exposure.mode} (listen host ${exposure.listenHost}); internet reachable by configuration: ${reachable}; personal computer: ${exposure.personalComputer ? 'yes' : 'no'}\n`,
    );
    if (exposure.publicUrl) io.out.write(`Public URL: ${exposure.publicUrl}\n`);
    for (const reason of exposure.reasons) io.out.write(reason + '\n');
  }
  return EXIT.ok;
}

export async function run(
  args: readonly string[],
  io: GatewayCliIo,
  shutdown: Shutdown = shutdownSignal,
): Promise<number> {
  let failed = false;
  let pending = 0;
  let closed = false;
  const disable = () => {
    failed = true;
  };
  const stream = io.err;
  const cleanup = () => {
    if (closed && !pending && stream instanceof EventEmitter)
      stream.off('error', disable);
  };
  if (stream instanceof EventEmitter) stream.on('error', disable);
  const err: Output = {
    get writableNeedDrain() {
      return stream.writableNeedDrain;
    },
    write(text) {
      if (failed) return;
      try {
        if (stream instanceof Writable) {
          pending++;
          try {
            stream.write(text, (error) => {
              if (error) disable();
              pending--;
              setImmediate(cleanup);
            });
          } catch {
            pending--;
            disable();
          }
        } else stream.write(text);
      } catch {
        disable();
      }
    },
  };
  try {
    return await commandLine(args, { ...io, err }, shutdown);
  } finally {
    closed = true;
    setImmediate(cleanup);
  }
}

async function commandLine(
  args: readonly string[],
  io: GatewayCliIo,
  shutdown: Shutdown,
) {
  const [command, ...rest] = args;
  if (command === '--help' || command === '-h') {
    io.out.write(USAGE);
    return EXIT.ok;
  }
  if (command === GATEWAY_COMMANDS.SERVICE_RUN)
    return (await import('./service-run')).serviceRun(rest, {
      role: BUYER_GATEWAY_SERVICE,
    });
  if (command === GATEWAY_COMMANDS.SERVICE) {
    const [action, ...flags] = rest;
    if (
      !Object.values<string | undefined>(SERVICE_COMMANDS).includes(action) ||
      flags.some((flag) => flag !== '--dry-run')
    ) {
      io.err.write(USAGE);
      return EXIT.failure;
    }
    const { defaultServiceSystem, serviceCommand } =
      await import('./cli-service');
    const { GATEWAY_SERVICE_PROFILE } = await import('./buyer-gateway-service');
    return (
      (await serviceCommand(
        action,
        { dryRun: flags.includes('--dry-run') },
        {
          cwd: process.cwd(),
          env: io.environment,
          stdout: (line) => io.out.write(line),
          stderr: (line) => io.err.write(line),
        },
        io.service ?? defaultServiceSystem(io.environment),
        GATEWAY_SERVICE_PROFILE,
      )) ?? EXIT.failure
    );
  }
  if (!isGatewayCommand(command)) {
    io.err.write(USAGE);
    return EXIT.failure;
  }
  let flags: ReturnType<typeof parseFlags>;
  try {
    flags = parseFlags(rest);
  } catch {
    return fail(io, rest.includes('--json'), GATEWAY_STARTUP_CODES.OPTIONS);
  }
  const settingFlags =
    flags.port !== undefined ||
    flags.upstreamPort !== undefined ||
    flags.addressMode !== undefined;
  if (
    (flags.managed && settingFlags) ||
    (command === GATEWAY_COMMANDS.STATUS && (flags.managed || settingFlags))
  )
    return fail(io, flags.json, GATEWAY_STARTUP_CODES.OPTIONS);
  if (command === GATEWAY_COMMANDS.STATUS) return status(flags, io);
  return start(flags, io, shutdown);
}

export async function main(args: readonly string[]) {
  const code = await run(args, {
    out: process.stdout,
    err: process.stderr,
    environment: process.env,
  });
  if (code !== EXIT.ok) process.exitCode = code;
}
