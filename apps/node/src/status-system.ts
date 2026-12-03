// What `gyblos seller status` reads outside its receipts: the service manager (asked with a fixed argv, no
// shell, a timeout and bounded output) or, inside the seller image, the container's process list; and the
// daemon's status.json (opened without following a link, bounded, never a FIFO or device). Tests replace
// the service manager, the process list, the index and the clock.
import { spawn } from 'node:child_process';
import { constants, lstat, open, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';

import { ENVIRONMENT_SWITCH, NODE_ENVIRONMENT } from '@gyblos/config';
import { homeLayout, ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import {
  EXIT,
  SELLER_SERVICE,
  SERVICE,
  SERVICE_ERRORS,
  SERVICE_KINDS,
  SERVICE_STATES,
  STATUS,
  type ServiceKind,
  type ServiceState,
} from './constants';
import { ServiceError, serviceLocation, type ServiceRole } from './service';
import { windowsServiceRunning } from './service-run';
import { installedTaskHome } from './service-windows';
import { parseDaemonStatus, type DaemonStatus } from './status';

export interface ProbeResult {
  code: number;
  output: string;
}

export interface StatusSystem {
  platform: NodeJS.Platform;
  uid: number | undefined;
  accountHome: string;
  // Runs a command without a shell and resolves its exit code and the start of its standard output.
  probe: (argv: readonly string[]) => Promise<ProbeResult>;
  // Inside the seller image: whether the daemon runs in this container.
  daemonInContainer: () => Promise<boolean>;
  fetch: DiscoveryFetch;
  now: () => number;
  // Windows: whether the home's service supervisor answers on its pipe.
  windowsServiceRunning?: (
    home: string,
    role?: ServiceRole,
  ) => Promise<boolean>;
}

// The job's own state line, one tab deep, reads running only while its process is alive; nested sections
// (endpoints, sockets) carry their own deeper `state =` lines.
const LAUNCHD_RUNNING = /^\tstate = running$/m;
const READ_ONLY_FILE =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function probeCommand(argv: readonly string[]) {
  return new Promise<ProbeResult>((done) => {
    const [command, ...args] = argv;
    const child = spawn(command!, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: STATUS.probeTimeoutMs,
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (output.length < STATUS.probeOutputCharacters) output += chunk;
    });
    child.on('error', () => done({ code: EXIT.failure, output: '' }));
    child.on('close', (code) => done({ code: code ?? EXIT.failure, output }));
  });
}

const PROCESS_ID = /^[0-9]+$/;

// Another process in this PID namespace whose arguments run the daemon's entry with `start`; `docker compose exec`
// shares the seller container's namespace, and its own CLI process is skipped.
export async function daemonProcess(
  procRoot = '/proc',
  ownPid = process.pid,
): Promise<boolean> {
  const entries = await readdir(procRoot);
  for (const entry of entries) {
    if (!PROCESS_ID.test(entry) || Number(entry) === ownPid) continue;
    let cmdline: string;
    try {
      cmdline = await readFile(`${procRoot}/${entry}/cmdline`, 'utf8');
    } catch {
      continue;
    }
    const argv = cmdline.split('\0');
    const at = argv.indexOf(SERVICE.entry);
    // The daemon is the entry's `start`; other `gyblos` commands run through the same entry.
    if (
      at !== -1 &&
      SERVICE.start.every((part, index) => argv[at + 1 + index] === part)
    )
      return true;
  }
  return false;
}

export function defaultStatusSystem(): StatusSystem {
  return {
    platform: process.platform,
    uid: process.getuid?.(),
    accountHome: homedir(),
    probe: probeCommand,
    daemonInContainer: () => daemonProcess(),
    fetch: (input, init) => fetch(input, init),
    now: Date.now,
    windowsServiceRunning,
  };
}

async function installed(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// The seller image sets GYBLOS_CONTAINER=1; status then means the daemon in this container.
export const inContainer = (
  environment: Readonly<Record<string, string | undefined>>,
) => environment[NODE_ENVIRONMENT.container] === ENVIRONMENT_SWITCH.on;

// Windows has no uid; its service is the account's scheduled task.
const NO_UID = -1;

function serviceKind(system: Pick<StatusSystem, 'platform' | 'uid'>) {
  if (system.platform === 'win32') return SERVICE_KINDS.SCHEDULED_TASK;
  if (system.uid === undefined || system.uid === 0) return undefined;
  if (system.platform === 'linux') return SERVICE_KINDS.SYSTEMD_USER;
  if (system.platform === 'darwin') return SERVICE_KINDS.LAUNCHD;
  return undefined;
}

// Units and agents installed from a checkout before bin.ts run this file, kept only as a compatibility
// shim (apps/node/src/main.ts); status asks their operators to reinstall.
export const LEGACY_SERVICE_ENTRY = 'apps/node/src/main.ts';

function startsBareDaemon(definition: string, kind: ServiceKind) {
  const [seller, start] = SERVICE.start;
  if (kind === SERVICE_KINDS.LAUNCHD)
    return new RegExp(
      `<string>(?!${seller}<)[^<]*</string>\\s*<string>${start}</string>`,
    ).test(definition);
  return definition
    .split('\n')
    .some(
      (line) =>
        line.startsWith('ExecStart=') &&
        line.endsWith(` ${start}`) &&
        !line.endsWith(` ${seller} ${start}`),
    );
}

export async function legacyService(
  system: Pick<StatusSystem, 'platform' | 'uid' | 'accountHome'>,
) {
  const kind = serviceKind(system);
  if (!kind || system.uid === undefined) return false;
  let path: string;
  try {
    path = serviceLocation(kind, system.accountHome, system.uid).path;
    await lstat(path);
  } catch {
    return false;
  }
  const definition = await readFile(path, 'utf8').catch(() => undefined);
  if (definition === undefined)
    return (
      kind === SERVICE_KINDS.SYSTEMD_USER || kind === SERVICE_KINDS.LAUNCHD
    );
  return (
    definition.includes(LEGACY_SERVICE_ENTRY) ||
    startsBareDaemon(definition, kind)
  );
}

export async function requireCurrentService(
  system: Pick<StatusSystem, 'platform' | 'uid' | 'accountHome'>,
  path: string,
  role: ServiceRole = SELLER_SERVICE,
) {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new ServiceError(SERVICE_ERRORS.NOT_INSTALLED);
    throw error;
  }
  const kind = serviceKind(system);
  if (kind !== SERVICE_KINDS.SYSTEMD_USER && kind !== SERVICE_KINDS.LAUNCHD)
    return;
  const definition = await readFile(path, 'utf8').catch(() => undefined);
  if (
    definition === undefined ||
    (role.name === SELLER_SERVICE.name && startsBareDaemon(definition, kind))
  )
    throw new ServiceError(SERVICE_ERRORS.OUTDATED);
}

// The seller image's container, else the unit or agent `gyblos seller service install` writes, and whether
// its process runs now.
export async function serviceState(
  system: StatusSystem,
  environment: Readonly<Record<string, string | undefined>>,
  role: ServiceRole = SELLER_SERVICE,
): Promise<ServiceState> {
  if (role.name === SELLER_SERVICE.name && inContainer(environment)) {
    try {
      return (await system.daemonInContainer())
        ? SERVICE_STATES.ACTIVE
        : SERVICE_STATES.INACTIVE;
    } catch {
      return SERVICE_STATES.UNKNOWN;
    }
  }
  const kind = serviceKind(system);
  if (!kind) return SERVICE_STATES.UNKNOWN;
  try {
    if (
      !(await installed(
        serviceLocation(kind, system.accountHome, system.uid ?? NO_UID, role)
          .path,
      ))
    )
      return SERVICE_STATES.NOT_INSTALLED;
  } catch {
    return SERVICE_STATES.UNKNOWN;
  }
  if (kind === SERVICE_KINDS.SCHEDULED_TASK) {
    if (!system.windowsServiceRunning) return SERVICE_STATES.UNKNOWN;
    return (await system.windowsServiceRunning(
      (role.privateSettings
        ? await installedTaskHome(system.accountHome, role)
        : undefined) ?? homeLayout(environment).root,
      role,
    ))
      ? SERVICE_STATES.ACTIVE
      : SERVICE_STATES.INACTIVE;
  }
  if (kind === SERVICE_KINDS.LAUNCHD) {
    const { code, output } = await system.probe([
      'launchctl',
      'print',
      `gui/${system.uid}/${role.label}`,
    ]);
    return code === EXIT.ok && LAUNCHD_RUNNING.test(output)
      ? SERVICE_STATES.ACTIVE
      : SERVICE_STATES.INACTIVE;
  }
  // is-active is non-zero while systemd waits to restart a failed seller.
  const { code } = await system.probe([
    'systemctl',
    '--user',
    'is-active',
    '--quiet',
    role.unit,
  ]);
  return code === EXIT.ok ? SERVICE_STATES.ACTIVE : SERVICE_STATES.INACTIVE;
}

export type DaemonFile =
  | { kind: 'missing' }
  | { kind: 'unreadable' }
  | { kind: 'read'; status: DaemonStatus; updatedAt: number };

export async function readDaemonStatus(
  homeEnvironment: Readonly<Record<string, string | undefined>>,
): Promise<DaemonFile> {
  const path = rolePathIn(homeEnvironment, P2P_ROLES.SELLER, ROLE_FILES.status);
  let file;
  try {
    file = await open(path, READ_ONLY_FILE);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unreadable' };
  }
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > STATUS.statusFileBytes)
      return { kind: 'unreadable' };
    const bytes = Buffer.alloc(STATUS.statusFileBytes + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > STATUS.statusFileBytes) return { kind: 'unreadable' };
    const status = parseDaemonStatus(
      bytes.subarray(0, bytesRead).toString('utf8'),
    );
    return status
      ? { kind: 'read', status, updatedAt: stats.mtimeMs }
      : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  } finally {
    // A failed close of a read-only handle changes nothing that was read.
    await file.close().catch(() => undefined);
  }
}
