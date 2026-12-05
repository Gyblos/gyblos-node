import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';

import {
  PORTAL_ADDRESS_MODES,
  PORTAL_COMMANDS,
  PORTAL_DEFAULTS,
  PORTAL_EXPOSURE_MODE,
  PORTAL_SHARING_NOTICE,
  PORTAL_STARTUP_CODES,
  type PortalCommand,
  type PortalStartupCode,
} from '@gyblos/buyer/portal-constants';
import {
  BuyerPortalStartupError,
  startBuyerPortal,
} from '@gyblos/buyer/portal-startup';
import { buyerPortalStatus } from '@gyblos/buyer/portal-status';
import { readTunnelState } from '@gyblos/buyer/portal-tunnel-state';
import { homeLayout } from '@gyblos/config/home';
import {
  buyerPortalLayout,
  buyerTunnelLayout,
} from '@gyblos/config/home-portal';
import { shutdownSignal } from '@gyblos/runtime';
import { createDiagnosticLog } from '@gyblos/runtime/diagnostics';

import { configuredExposure } from './buyer-portal-exposure';
import { BUYER_PORTAL_SERVICE } from './buyer-portal-service-constants';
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
export interface PortalCliIo {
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

const USAGE = `Usage: gyblos buyer portal ${PORTAL_COMMANDS.START} [--port <port>] [--upstream-port <port>] [--client-address-mode forwarded|cloudflare] [--json]
       gyblos buyer portal ${PORTAL_COMMANDS.STATUS} [--json]
       gyblos buyer portal service install|restart|uninstall [--dry-run]
`;

const HINTS: Readonly<Record<PortalStartupCode, string>> = {
  [PORTAL_STARTUP_CODES.OPTIONS]:
    'check the command and its flags; ports are numbers from 1 to 65535 (gyblos buyer portal --help)',
  [PORTAL_STARTUP_CODES.STATE]:
    'the portal state in the Gyblos home (buyer-gateway/) is unreadable or not private to this user',
  [PORTAL_STARTUP_CODES.RUNNING]:
    'another portal is running for this Gyblos home; stop it first',
  [PORTAL_STARTUP_CODES.UPSTREAM_ABSENT]: `no buyer answers on the upstream port; start \`gyblos buyer start\` first, or pass --upstream-port ${PORTAL_DEFAULTS.desktopUpstreamPort} for the desktop app's buyer`,
  [PORTAL_STARTUP_CODES.UPSTREAM_UNVERIFIED]:
    'the upstream did not demand an API key; the portal only fronts a buyer that requires one (`gyblos buyer start` or the desktop app), never `gyblos buyer free`',
  [PORTAL_STARTUP_CODES.PORT_IN_USE]:
    'the portal port is in use; stop the process using it or pass --port',
  [PORTAL_STARTUP_CODES.UNKNOWN]: 'unexpected startup failure',
  [PORTAL_STARTUP_CODES.STOP]:
    'the portal stopped but could not remove its state or lock in the Gyblos home (buyer-gateway/)',
};

const EXIT = { ok: 0, failure: 1 } as const;
const PORT_TEXT = /^\d{1,5}$/;

const isPortalCommand = (value: string | undefined): value is PortalCommand =>
  Object.values<string | undefined>(PORTAL_COMMANDS).includes(value);

function startupCode(error: unknown) {
  if (error instanceof ServiceError) return error;
  return error instanceof BuyerPortalStartupError
    ? error.code
    : PORTAL_STARTUP_CODES.UNKNOWN;
}

function fail(
  io: PortalCliIo,
  json: boolean,
  failure: PortalStartupCode | ServiceError,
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
      throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.OPTIONS);
    return Number(text);
  };
  const mode = values['client-address-mode'];
  if (
    mode !== undefined &&
    mode !== PORTAL_ADDRESS_MODES.FORWARDED &&
    mode !== PORTAL_ADDRESS_MODES.CLOUDFLARE
  )
    throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.OPTIONS);
  return {
    managed: values['service-environment'] === true,
    addressMode: mode,
    json: values.json === true,
    port: port(values.port),
    upstreamPort: port(values['upstream-port']),
  };
}

async function start(
  flags: ReturnType<typeof parseFlags>,
  io: PortalCliIo,
  shutdown: Shutdown,
) {
  const log = createDiagnosticLog(
    buyerPortalLayout(io.environment).diagnostics,
  );
  let portal: Awaited<ReturnType<typeof startBuyerPortal>>;
  try {
    const settings = flags.managed
      ? await (
          await import('./buyer-portal-service')
        ).managedPortalSettings(
          homeLayout(io.environment).files.portalEnvironment,
        )
      : flags;
    portal = await startBuyerPortal({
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
  const stopping = shutdown(portal.force, !flags.managed);
  const exposure = configuredExposure(io.environment);
  if (exposure.mode !== PORTAL_EXPOSURE_MODE.LOCAL)
    for (const reason of exposure.reasons) io.err.write(reason + '\n');
  io.err.write(`${PORTAL_SHARING_NOTICE}\n`);
  io.out.write(
    flags.json
      ? `${JSON.stringify({ ok: true, url: portal.url, upstreamPort: portal.upstreamPort, sharing: PORTAL_SHARING_NOTICE })}\n`
      : `Buyer portal listening on ${portal.url} (upstream buyer port ${portal.upstreamPort}); Ctrl-C stops it\n`,
  );
  try {
    await stopping.signalled;
    await portal.close();
    return EXIT.ok;
  } catch {
    io.err.write(
      `${PORTAL_STARTUP_CODES.STOP}: ${HINTS[PORTAL_STARTUP_CODES.STOP]}\n`,
    );
    return EXIT.failure;
  } finally {
    stopping.dispose();
    await log.close();
  }
}

async function status(flags: ReturnType<typeof parseFlags>, io: PortalCliIo) {
  let current: Awaited<ReturnType<typeof buyerPortalStatus>>;
  try {
    current = await buyerPortalStatus(io.environment);
  } catch (error) {
    return fail(io, flags.json, startupCode(error));
  }
  const manager = await serviceState(
    io.status ?? defaultStatusSystem(),
    io.environment,
    BUYER_PORTAL_SERVICE,
  );
  const service =
    manager === SERVICE_STATES.NOT_INSTALLED ? undefined : manager;
  const tunnel = await readTunnelState(buyerTunnelLayout(io.environment)).catch(
    () => null,
  );
  const matched =
    current.running === true &&
    tunnel?.port === current.port &&
    tunnel.upstreamPort === current.upstreamPort
      ? tunnel
      : undefined;
  const exposure = configuredExposure(
    io.environment,
    matched?.publicUrl,
    tunnel === null ? null : matched?.ready,
  );
  if (flags.json)
    io.out.write(`${JSON.stringify({ ...current, service, exposure })}\n`);
  else if (current.running === null)
    io.out.write('Buyer portal: activity unknown (private status is stale)\n');
  else if (!current.running) io.out.write('Buyer portal: not running\n');
  else
    io.out.write(
      `Buyer portal: running on port ${current.port} (${current.draining ? 'draining' : current.ready ? 'ready' : 'upstream unavailable'}), upstream buyer port ${current.upstreamPort}${current.inFlight === undefined ? '' : ', in flight: ' + current.inFlight}${current.unidentified ? ' (requests with no usable client address)' : ''}\n`,
    );
  if (!flags.json && current.running === true && current.keys)
    for (const [prefix, key] of Object.entries(current.keys))
      io.out.write(
        `Key ${prefix}: accepted ${key.accepted}, buyer refusals ${key.buyerRefusals}, portal refusals ${key.portalRefusals}, rate refusals ${key.rateRefusals}, concurrency refusals ${key.concurrencyRefusals}, peak in flight ${key.peakInFlight}, first seen ${new Date(key.firstSeen).toISOString()}, last seen ${new Date(key.lastSeen).toISOString()}\n`,
      );
  if (!flags.json && service) io.out.write(`Portal service: ${service}\n`);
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
  io: PortalCliIo,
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
  io: PortalCliIo,
  shutdown: Shutdown,
) {
  const [command, ...rest] = args;
  if (command === '--help' || command === '-h') {
    io.out.write(USAGE);
    return EXIT.ok;
  }
  if (command === PORTAL_COMMANDS.SERVICE_RUN)
    return (await import('./service-run')).serviceRun(rest, {
      role: BUYER_PORTAL_SERVICE,
    });
  if (command === PORTAL_COMMANDS.SERVICE) {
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
    const { PORTAL_SERVICE_PROFILE } = await import('./buyer-portal-service');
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
        PORTAL_SERVICE_PROFILE,
      )) ?? EXIT.failure
    );
  }
  if (!isPortalCommand(command)) {
    io.err.write(USAGE);
    return EXIT.failure;
  }
  let flags: ReturnType<typeof parseFlags>;
  try {
    flags = parseFlags(rest);
  } catch {
    return fail(io, rest.includes('--json'), PORTAL_STARTUP_CODES.OPTIONS);
  }
  const settingFlags =
    flags.port !== undefined ||
    flags.upstreamPort !== undefined ||
    flags.addressMode !== undefined;
  if (
    (flags.managed && settingFlags) ||
    (command === PORTAL_COMMANDS.STATUS && (flags.managed || settingFlags))
  )
    return fail(io, flags.json, PORTAL_STARTUP_CODES.OPTIONS);
  if (command === PORTAL_COMMANDS.STATUS) return status(flags, io);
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
