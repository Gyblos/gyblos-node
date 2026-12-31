import { spawn } from 'node:child_process';
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';

import {
  ENVIRONMENT_SWITCH,
  NODE_ENVIRONMENT,
  RUN_MODES,
  runMode,
} from '@gyblos/config';
import { homeLayout } from '@gyblos/config/home';
import { nodeConfigPath } from '@gyblos/node/node-config-file';
import type { DoctorProbes } from '@gyblos/node/seller-doctor';

import { doctor } from './cli-doctor';
import { failureEntry } from './cli-failure';
import { jsonFailure, jsonSuccess } from './cli-json';
import { commandsFor } from './cli-next';
import {
  defaultServiceSystem,
  ephemeralLauncher,
  type ServiceSystem,
} from './cli-service-system';
import {
  EXIT,
  SERVICE,
  SERVICE_COMMANDS,
  SERVICE_ERRORS,
  SERVICE_KINDS,
  type ServiceCommand,
  type ServiceErrorCode,
  type ServiceKind,
} from './constants';
import {
  DEFAULT_MEMORY_MAX,
  ServiceError,
  serviceLocation,
  servicePlan,
  type ServiceInput,
} from './service';
import { readEnvironmentFile } from './service-environment';
import { waitForAgentUnload } from './service-restart';
import { LEGACY_SERVICE_ENTRY, requireCurrentService } from './status-system';

export type { ServiceSystem } from './cli-service-system';
export { defaultServiceSystem } from './cli-service-system';

const HINTS: Readonly<Record<ServiceErrorCode, string>> = {
  [SERVICE_ERRORS.UNSAFE_PATH]:
    'paths must be absolute, without quotes, backslashes, `%`, `$` or control characters',
  [SERVICE_ERRORS.MEMORY_INVALID]: '--memory takes a size such as 3G or 3072M',
  [SERVICE_ERRORS.MEMORY_TOO_LOW]: `--memory must be at least ${DEFAULT_MEMORY_MAX}: an Ollama engine needs that headroom above the seller itself`,
  [SERVICE_ERRORS.CPU_INVALID]: '--cpu takes a percentage such as 100%',
  [SERVICE_ERRORS.PLATFORM_UNSUPPORTED]:
    'services are supported on Linux (systemd) and macOS (launchd); on Windows, install with `npm install -g gyblos` and run `gyblos seller start` in a terminal you keep open',
  [SERVICE_ERRORS.ROOT_REFUSED]:
    'install as the account that owns the seller home and keys (for example `sudo -iu <account>`), never as root',
  [SERVICE_ERRORS.ENVIRONMENT_UNREADABLE]:
    'the environment file must be a regular file you own, mode 0600 (chmod 600), not a symlink',
  [SERVICE_ERRORS.ENVIRONMENT_INVALID]:
    'each line must be NAME=value: no spaces, quotes, `$`, backticks, backslashes, `#`, `~` or shell operators in the value',
  [SERVICE_ERRORS.ENVIRONMENT_RESERVED]:
    'the environment file may not set GYBLOS_HOME, GYBLOS_CONFIG, GYBLOS_CONTAINER, GYBLOS_PACKAGED, GYBLOS_LAUNCHER, PATH, HOME, shell variables (UID, IFS, BASH*, …) or NODE_*/LD_*/DYLD_*/TSX_*/OPENSSL_* variables',
  [SERVICE_ERRORS.ALREADY_INSTALLED]:
    'run `gyblos seller service uninstall` first',
  [SERVICE_ERRORS.RESTART_INCOMPLETE]:
    'the seller stopped but did not end in time to start again; run the command above, or `gyblos seller service restart` again',
  [SERVICE_ERRORS.NOT_INSTALLED]:
    'Not installed: there is no background service. A seller started with `gyblos seller start` stops with Ctrl+C; to run it in the background, use `gyblos seller service install`',
  [SERVICE_ERRORS.DOCTOR_NOT_READY]:
    'the service sees only the environment file, GYBLOS_HOME and GYBLOS_CONFIG; fix the failures above',
  [SERVICE_ERRORS.EPHEMERAL_INSTALL]:
    'this gyblos runs from a temporary cache (npx, pnpm dlx, bunx) the service could not rely on: install it with `npm install -g gyblos`, then run `gyblos seller service install`',
  [SERVICE_ERRORS.COMMAND_FAILED]:
    'see the error above; `gyblos seller service uninstall` removes the unit',
  [SERVICE_ERRORS.OUTDATED]: `this service still starts the seller with a removed entry (the top-level gyblos start command or \`${LEGACY_SERVICE_ENTRY}\`), or its definition cannot be read: reinstall it with \`gyblos seller service uninstall\`, then \`gyblos seller service install\``,
};

export interface ServiceOptions {
  memory?: string;
  cpu?: string;
  dryRun: boolean;
}

interface ServiceOutput {
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  doctor?: DoctorProbes;
  json?: boolean;
}

// The installing account, never root: doctor checks that the keys belong to the account running it.
function account(system: ServiceSystem): { kind: ServiceKind; uid: number } {
  let kind: ServiceKind;
  if (system.platform === 'darwin') kind = SERVICE_KINDS.LAUNCHD;
  else if (system.platform === 'linux') kind = SERVICE_KINDS.SYSTEMD_USER;
  else throw new ServiceError(SERVICE_ERRORS.PLATFORM_UNSUPPORTED);
  if (system.uid === undefined || system.uid === 0)
    throw new ServiceError(SERVICE_ERRORS.ROOT_REFUSED);
  return { kind, uid: system.uid };
}

// The seller home the service uses, absolute from where the command runs.
const sellerHome = (output: ServiceOutput) =>
  resolve(output.cwd, homeLayout(output.env).root);
async function serviceInput(
  system: ServiceSystem,
  options: ServiceOptions,
  output: ServiceOutput,
): Promise<ServiceInput> {
  // npx unpacks into a cache it may clear; a service must run an installed copy.
  if (system.launcher && ephemeralLauncher(system.launcher))
    throw new ServiceError(SERVICE_ERRORS.EPHEMERAL_INSTALL);
  const owner = account(system);
  const layout = homeLayout({ GYBLOS_HOME: sellerHome(output) });
  return {
    ...owner,
    nodePath: system.nodePath,
    repository: system.repository,
    ...(system.launcher === undefined ? {} : { launcher: system.launcher }),
    home: layout.root,
    config: nodeConfigPath(output.env, output.cwd).path,
    environmentFile: layout.files.sellerEnvironment,
    logFile: layout.files.serviceLog,
    accountHome: system.accountHome,
    memoryMax: options.memory ?? DEFAULT_MEMORY_MAX,
    cpuQuota: options.cpu ?? SERVICE.defaultCpuQuota,
  };
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const quietOf = (output: ServiceOutput) => ({
  quiet: output.json === true,
});

async function runAll(
  commands: readonly string[][],
  system: ServiceSystem,
  output: ServiceOutput,
) {
  for (const command of commands)
    if ((await system.run(command, quietOf(output))) !== EXIT.ok) {
      output.stderr(`command failed: ${command.join(' ')}\n`);
      throw new ServiceError(SERVICE_ERRORS.COMMAND_FAILED);
    }
}

async function install(
  system: ServiceSystem,
  options: ServiceOptions,
  output: ServiceOutput,
) {
  const input = await serviceInput(system, options, output);
  const plan = servicePlan(input);
  if (input.launcher?.includes(`${sep}.nvm${sep}versions${sep}`))
    output.stdout(
      'Note: this gyblos belongs to one nvm Node version; removing that version, or updating gyblos under another, leaves the service on the old copy. Reinstall the service after updating.\n',
    );
  const values = await readEnvironmentFile(input.environmentFile);
  if (!values)
    output.stdout(
      `No ${input.environmentFile}: put any api_key_env variables there, mode 0600.\n`,
    );
  const ready = await doctor(
    {
      env: {
        ...values,
        GYBLOS_HOME: input.home,
        GYBLOS_CONFIG: input.config,
        // Its hints spell commands as the packaged release types them.
        ...(input.launcher === undefined
          ? {}
          : { [NODE_ENVIRONMENT.packaged]: ENVIRONMENT_SWITCH.on }),
      },
      cwd: output.cwd,
      probes: output.doctor,
      online: false,
    },
    output,
  );
  if (!ready) throw new ServiceError(SERVICE_ERRORS.DOCTOR_NOT_READY);
  if (options.dryRun) {
    output.stdout(`Unit file: ${plan.path}\n${plan.contents}`);
    output.stdout('Commands:\n');
    for (const command of plan.enable)
      output.stdout(`  ${command.join(' ')}\n`);
    return {
      command: SERVICE_COMMANDS.INSTALL,
      path: plan.path,
      dryRun: true,
      files: [],
      contents: plan.contents,
      commands: plan.enable.map((command) => command.join(' ')),
    };
  }
  if (await exists(plan.path))
    throw new ServiceError(SERVICE_ERRORS.ALREADY_INSTALLED);
  await mkdir(dirname(plan.path), { recursive: true });
  await writeFile(plan.path, plan.contents, {
    flag: 'wx',
    mode: SERVICE.unitMode,
  });
  await runAll(plan.enable, system, output);
  output.stdout(`Installed and started: ${plan.path}\n`);
  for (const note of plan.notes) output.stdout(`Note: ${note}\n`);
  return {
    command: SERVICE_COMMANDS.INSTALL,
    path: plan.path,
    installed: true,
    notes: plan.notes,
  };
}

async function uninstall(
  system: ServiceSystem,
  options: ServiceOptions,
  output: ServiceOutput,
) {
  const { kind, uid } = account(system);
  const location = serviceLocation(kind, system.accountHome, uid);
  if (!(await exists(location.path))) {
    output.stdout(`Not installed: ${location.path}\n`);
    return {
      command: SERVICE_COMMANDS.UNINSTALL,
      path: location.path,
      installed: false,
    };
  }
  if (options.dryRun) {
    output.stdout(`Would stop and remove ${location.path}\n`);
    return {
      command: SERVICE_COMMANDS.UNINSTALL,
      path: location.path,
      installed: true,
      dryRun: true,
    };
  }
  for (const command of location.disable)
    await system.run(command, quietOf(output));
  await rm(location.path);
  await runAll(location.reload, system, output);
  output.stdout(`Removed: ${location.path}\n`);
  return {
    command: SERVICE_COMMANDS.UNINSTALL,
    path: location.path,
    installed: true,
    removed: true,
  };
}

function dryRun(
  command: ServiceCommand,
  path: string,
  commands: readonly string[][],
  output: ServiceOutput,
) {
  const lines = commands.map((argv) => argv.join(' '));
  output.stdout(`Commands:\n${lines.map((line) => `  ${line}\n`).join('')}`);
  return { command, path, dryRun: true, commands: lines };
}

function located(system: ServiceSystem) {
  const { kind, uid } = account(system);
  return { kind, uid, ...serviceLocation(kind, system.accountHome, uid) };
}

async function stop(
  system: ServiceSystem,
  options: ServiceOptions,
  output: ServiceOutput,
) {
  const { kind, uid, ...location } = located(system);
  const { path } = location;
  if (!(await exists(path)))
    throw new ServiceError(SERVICE_ERRORS.NOT_INSTALLED);
  const command = SERVICE_COMMANDS.STOP;
  if (options.dryRun) return dryRun(command, path, location.stop, output);
  if (kind === SERVICE_KINDS.LAUNCHD) {
    const agent = `gui/${uid}/${SERVICE.label}`;
    if (await system.launchAgentLoaded(agent))
      for (const argv of location.stop) await system.run(argv, quietOf(output));
    await waitForAgentUnload(system, agent);
  } else await runAll(location.stop, system, output);
  output.stdout(`Stopped: ${path}\n`);
  return { command, path, stopped: true };
}

async function reload(
  system: ServiceSystem,
  commands: readonly string[][],
  path: string,
  output: ServiceOutput,
) {
  const { kind, uid } = account(system);
  // bootout fails when the agent is not loaded; what counts is that it is gone before bootstrap.
  const [clear, ...rest] = commands;
  await system.run(clear!, { quiet: true });
  if (kind !== SERVICE_KINDS.LAUNCHD) return runAll(rest, system, output);
  try {
    await waitForAgentUnload(system, `gui/${uid}/${SERVICE.label}`);
    await runAll(rest, system, output);
  } catch {
    // Service paths never contain quotes (UNSAFE_PATH), so single quotes keep a home with spaces whole.
    output.stderr(`launchctl bootstrap gui/${uid} '${path}'\n`);
    throw new ServiceError(SERVICE_ERRORS.RESTART_INCOMPLETE);
  }
}

async function start(
  system: ServiceSystem,
  options: ServiceOptions,
  output: ServiceOutput,
) {
  const { kind, uid, ...location } = located(system);
  const { path } = location;
  await requireCurrentService(system, path);
  const command = SERVICE_COMMANDS.START;
  if (options.dryRun) return dryRun(command, path, location.start, output);
  if (
    kind === SERVICE_KINDS.LAUNCHD &&
    (await system.launchAgentRunning(`gui/${uid}/${SERVICE.label}`))
  ) {
    output.stdout(`Already started: ${path}\n`);
    return { command, path, started: true };
  }
  await reload(system, location.start, path, output);
  output.stdout(`Started: ${path}\n`);
  return { command, path, started: true };
}

async function restart(
  system: ServiceSystem,
  options: ServiceOptions,
  output: ServiceOutput,
) {
  const { path, restart: commands } = located(system);
  await requireCurrentService(system, path);
  const command = SERVICE_COMMANDS.RESTART;
  if (options.dryRun) return dryRun(command, path, commands, output);
  await reload(system, commands, path, output);
  output.stdout(`Restarted: ${path}\n`);
  return { command, path, restarted: true };
}

const COMMANDS = {
  [SERVICE_COMMANDS.INSTALL]: install,
  [SERVICE_COMMANDS.UNINSTALL]: uninstall,
  [SERVICE_COMMANDS.STOP]: stop,
  [SERVICE_COMMANDS.START]: start,
  [SERVICE_COMMANDS.RESTART]: restart,
} as const;

const isServiceCommand = (value: string | undefined): value is ServiceCommand =>
  Object.values<string | undefined>(SERVICE_COMMANDS).includes(value);

export async function serviceCommand(
  command: string | undefined,
  options: ServiceOptions,
  output: ServiceOutput,
  system: ServiceSystem = defaultServiceSystem(),
) {
  if (!isServiceCommand(command)) return undefined;
  const json = output.json === true;
  const report: ServiceOutput = json
    ? { ...output, stdout: () => undefined, stderr: () => undefined }
    : output;
  try {
    const data = await COMMANDS[command](system, options, report);
    if (json) jsonSuccess(output, data);
    return EXIT.ok;
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    const message = `${error.code}: ${commandsFor(runMode(output.env), HINTS[error.code])}`;
    if (json)
      return jsonFailure(
        output,
        failureEntry(error.code),
        message,
        EXIT.failure,
        {
          code: error.code,
        },
      );
    output.stderr(`${message}\n`);
    return EXIT.failure;
  }
}
