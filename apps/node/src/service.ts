// Renders the seller's background service for the account that installs it: a systemd user unit, a macOS
// launch agent or a Windows scheduled task (service-windows.ts), plus the commands that enable and remove it. Pure text; never touches the file system,
// runs a command or reads the environment file it names.
import { join } from 'node:path';

import { DIAGNOSTICS } from '@gyblos/config';
import type { homeLayout } from '@gyblos/config/home';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';

import {
  SELLER_SERVICE,
  SERVICE,
  SERVICE_ERRORS,
  SERVICE_KINDS,
  type ServiceErrorCode,
  type ServiceKind,
} from './constants';
import { taskLocation, taskPlan } from './service-windows';

export class ServiceError extends Error {
  constructor(readonly code: ServiceErrorCode) {
    super(code);
  }
}

const MEBIBYTE = DIAGNOSTICS.kibibyte * DIAGNOSTICS.kibibyte;
const MEMORY_UNITS = 'KMGT';
// Startup refuses to warm an engine with less cgroup headroom than this above the seller itself, so a
// smaller MemoryMax makes the unit fail at every start. It is also the default.
const minimumMemoryBytes = (role: ServiceRole) =>
  DIAGNOSTICS.minimumCgroupHeadroomBytes + role.baselineBytes;
export const defaultMemoryMax = (role: ServiceRole) =>
  `${minimumMemoryBytes(role) / MEBIBYTE}M`;
export const DEFAULT_MEMORY_MAX = defaultMemoryMax(SELLER_SERVICE);

export interface ServiceRole {
  stopTimeoutSeconds?: number;
  privateSettings?: boolean;
  name: string;
  unit: string;
  label: string;
  description: string;
  start: readonly string[];
  baselineBytes: number;
  environmentFile: keyof ReturnType<typeof homeLayout>['files'];
  logFile: keyof ReturnType<typeof homeLayout>['files'];
  taskName: string;
  taskFile: string;
  taskScript: string;
  supervisorCommand: readonly string[];
  pipePrefix: string;
  pipeFile: string;
}

const SERVICE_IDENTIFIER = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const SERVICE_ARGV_TOKEN = /^[a-zA-Z0-9._-]+$/;
const SERVICE_DESCRIPTION = /^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$/;

export function checkServiceRole(role: ServiceRole) {
  const identifiers = [
    role.unit,
    role.label,
    role.taskFile,
    role.taskScript,
    role.pipeFile,
    ...role.taskName.split('\\'),
  ];
  if (
    !identifiers.every((value) => SERVICE_IDENTIFIER.test(value)) ||
    !SERVICE_DESCRIPTION.test(role.description) ||
    role.start.length === 0 ||
    role.supervisorCommand.length === 0 ||
    ![...role.start, ...role.supervisorCommand].every((token) =>
      SERVICE_ARGV_TOKEN.test(token),
    )
  )
    throw new ServiceError(SERVICE_ERRORS.UNSAFE_PATH);
}

export interface ServiceInput {
  kind: ServiceKind;
  // Absolute paths, all checked for characters a unit or plist would misread. From a checkout the service
  // runs this Node with tsx in the repository; the packaged release runs its launcher from its home.
  nodePath: string;
  repository: string;
  launcher?: string;
  home: string;
  config: string;
  environmentFile: string;
  logFile: string;
  // The installing account's operating-system home, where its units and agents live.
  accountHome: string;
  // The account's uid: launchd's GUI domain is per uid.
  uid: number;
  // Windows: the account's SID, which the scheduled task runs as.
  windowsUser?: string;
  memoryMax: string;
  cpuQuota: string;
}

export interface ServiceLocation {
  path: string;
  // Other files the service owns, removed with it.
  files?: string[];
  disable: string[][];
  reload: string[][];
  // Restarts the installed service in place, keeping its definition, config path and limits.
  restart: string[][];
}

export interface ServicePlan extends ServiceLocation {
  contents: string;
  // How the file is written; Task Scheduler reads its XML as UTF-16.
  encoding?: 'utf16le';
  // Files written with it (the Windows task's script), replaced on every install.
  extra?: { path: string; contents: string }[];
  enable: string[][];
  notes: string[];
}

// Absolute, no control characters, and none of the characters systemd expands (`%`, `$`) or that would
// need quoting rules beyond one plain double-quoted word.
function checkPath(path: string) {
  if (!path.startsWith('/') || /[\0-\x1f\x7f"'\\%$`]/.test(path))
    throw new ServiceError(SERVICE_ERRORS.UNSAFE_PATH);
  return path;
}

export function memoryBytes(value: string) {
  const match = /^(\d+)([KMGT])?$/.exec(value);
  if (!match) throw new ServiceError(SERVICE_ERRORS.MEMORY_INVALID);
  const exponent = match[2] ? MEMORY_UNITS.indexOf(match[2]) + 1 : 0;
  return Number(match[1]) * DIAGNOSTICS.kibibyte ** exponent;
}

function checkInput(input: ServiceInput, role: ServiceRole) {
  for (const path of [
    ...(input.launcher === undefined
      ? [input.nodePath, input.repository]
      : [input.launcher]),
    input.home,
    input.config,
    input.environmentFile,
    input.logFile,
    input.accountHome,
  ])
    checkPath(path);
  if (memoryBytes(input.memoryMax) < minimumMemoryBytes(role))
    throw new ServiceError(SERVICE_ERRORS.MEMORY_TOO_LOW);
  if (!/^[1-9]\d{0,4}%$/.test(input.cpuQuota))
    throw new ServiceError(SERVICE_ERRORS.CPU_INVALID);
}

const quoted = (value: string) => `"${value}"`;
const nodeBin = (nodePath: string) =>
  nodePath.slice(0, nodePath.lastIndexOf('/'));

// What the service executes, where and with which PATH: the packaged launcher needs no Node on PATH.
function program(input: ServiceInput, role: ServiceRole) {
  if (input.launcher !== undefined)
    return {
      argv: [input.launcher, ...role.start],
      workingDirectory: input.home,
      path: SERVICE.systemPath,
    };
  return {
    argv: [input.nodePath, '--import', 'tsx', SERVICE.entry, ...role.start],
    workingDirectory: input.repository,
    path: `${nodeBin(input.nodePath)}:${SERVICE.systemPath}`,
  };
}

function systemdUnit(input: ServiceInput, role: ServiceRole) {
  const run = program(input, role);
  const [executable, ...args] = run.argv;
  return [
    '[Unit]',
    `Description=${role.description}`,
    'Wants=network-online.target',
    'After=network-online.target',
    `StartLimitIntervalSec=${SERVICE.startLimitIntervalSeconds}`,
    `StartLimitBurst=${SERVICE.startLimitBurst}`,
    '',
    '[Service]',
    'Type=simple',
    // A path setting: systemd takes it verbatim and refuses quotes.
    `WorkingDirectory=${run.workingDirectory}`,
    // Optional: the relay token and API keys live here, never in the unit. systemd lets it override the
    // Environment= lines below, so install refuses those names in the file.
    ...(role.privateSettings
      ? []
      : [`EnvironmentFile=-${input.environmentFile}`]),
    `Environment=${quoted(`GYBLOS_HOME=${input.home}`)}`,
    `Environment=${quoted(`GYBLOS_CONFIG=${input.config}`)}`,
    `Environment=${quoted(`PATH=${run.path}`)}`,
    `ExecStart=${quoted(executable!)} ${args.join(' ')}`,
    'KillSignal=SIGINT',
    `TimeoutStopSec=${role.stopTimeoutSeconds ?? SERVICE.stopTimeoutSeconds}`,
    'Restart=on-failure',
    `RestartSec=${SERVICE.restartSeconds}`,
    `CPUQuota=${input.cpuQuota}`,
    `MemoryMax=${input.memoryMax}`,
    `UMask=${SERVICE.umaskOctal}`,
    'NoNewPrivileges=true',
    ...(role.privateSettings
      ? [
          'PrivateTmp=true',
          'ProtectSystem=strict',
          'ProtectHome=read-only',
          `ReadWritePaths="${buyerGatewayLayout({ GYBLOS_HOME: input.home }).root}"`,
          'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6',
          'LockPersonality=true',
          'CapabilityBoundingSet=',
        ]
      : []),
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

const xml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
const plistString = (value: string) => `<string>${xml(value)}</string>`;

// launchd has no environment-file setting: a fixed shell line loads it, with both paths passed as
// arguments so they are never parsed as shell text. Install accepts only lines that sh and systemd read
// the same way.
const LAUNCH_SCRIPT =
  'set -a; if [ -f "$0" ]; then . "$0"; fi; set +a; exec "$@"';

function launchAgent(input: ServiceInput, role: ServiceRole) {
  const run = program(input, role);
  const environment = {
    GYBLOS_HOME: input.home,
    GYBLOS_CONFIG: input.config,
    PATH: run.path,
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  ${plistString(role.label)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...(role.privateSettings
      ? run.argv
      : ['/bin/sh', '-c', LAUNCH_SCRIPT, input.environmentFile, ...run.argv]
    ).map((argument) => `    ${plistString(argument)}`),
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  ${plistString(run.workingDirectory)}`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...Object.entries(environment).flatMap(([key, value]) => [
      `    <key>${key}</key>`,
      `    ${plistString(value)}`,
    ]),
    '  </dict>',
    '  <key>Umask</key>',
    `  <integer>${SERVICE.umask}</integer>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>ThrottleInterval</key>',
    `  <integer>${SERVICE.restartSeconds}</integer>`,
    '  <key>ExitTimeOut</key>',
    `  <integer>${role.stopTimeoutSeconds ?? SERVICE.stopTimeoutSeconds}</integer>`,
    '  <key>StandardOutPath</key>',
    `  ${plistString(input.logFile)}`,
    '  <key>StandardErrorPath</key>',
    `  ${plistString(input.logFile)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

// Where the service lives and how it is removed; needs no limits or product paths, so uninstall works
// whatever the current directory or options.
export function serviceLocation(
  kind: ServiceKind,
  accountHome: string,
  uid: number,
  role: ServiceRole = SELLER_SERVICE,
): ServiceLocation {
  if (kind === SERVICE_KINDS.SCHEDULED_TASK)
    return taskLocation(accountHome, role);
  checkServiceRole(role);
  if (kind === SERVICE_KINDS.LAUNCHD) {
    const path = join(
      checkPath(accountHome),
      SERVICE.launchAgentsDirectory,
      `${role.label}.plist`,
    );
    return {
      path,
      disable: [['launchctl', 'bootout', `gui/${uid}`, path]],
      reload: [],
      // bootout stops the agent gracefully (SIGTERM, as uninstall does); kickstart -k would kill it.
      restart: [
        ['launchctl', 'bootout', `gui/${uid}`, path],
        ['launchctl', 'bootstrap', `gui/${uid}`, path],
      ],
    };
  }
  return {
    path: join(checkPath(accountHome), SERVICE.systemdUserDirectory, role.unit),
    disable: [['systemctl', '--user', 'disable', '--now', role.unit]],
    reload: [['systemctl', '--user', 'daemon-reload']],
    restart: [['systemctl', '--user', 'restart', role.unit]],
  };
}

export function servicePlan(
  input: ServiceInput,
  role: ServiceRole = SELLER_SERVICE,
): ServicePlan {
  if (input.kind === SERVICE_KINDS.SCHEDULED_TASK) return taskPlan(input, role);
  checkInput(input, role);
  const location = serviceLocation(
    input.kind,
    input.accountHome,
    input.uid,
    role,
  );
  if (input.kind === SERVICE_KINDS.LAUNCHD)
    return {
      ...location,
      contents: launchAgent(input, role),
      enable: [['launchctl', 'bootstrap', `gui/${input.uid}`, location.path]],
      notes: [
        'It runs while you are logged in. macOS has no per-service memory or CPU limit; the startup headroom check still applies.',
      ],
    };
  return {
    ...location,
    contents: systemdUnit(input, role),
    enable: [
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'enable', '--now', role.unit],
    ],
    notes: [
      'A user service stops when you log out and does not start at boot unless lingering is on: `sudo loginctl enable-linger $USER`.',
    ],
  };
}
