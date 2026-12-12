import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import {
  ENVIRONMENT_SWITCH,
  INSTALLERS,
  NODE_ENVIRONMENT,
  RUN_MODES,
  runMode,
} from '@gyblos/config';
import {
  HOME_ENVIRONMENT,
  homeLayout,
  packagedReleaseLink,
  type HomeRole,
} from '@gyblos/config/home';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { boundedText } from '@gyblos/core/engine-http';
import type { DiscoveryFetch } from '@gyblos/discovery-http';

import {
  containerUpdate,
  latestRelease,
  newerVersion,
  UPDATE,
  UPDATE_COMMANDS,
  WINDOWS_NPM_STEPS,
} from './cli-update';
import {
  EXIT,
  SERVICE_COMMANDS,
  SERVICE_STATES,
  type ServiceState,
} from './constants';
import { discoverySettings, homeEnvironmentOf } from './seller-home';
import {
  defaultStatusSystem,
  legacyService,
  serviceState,
} from './status-system';

type Environment = Readonly<Record<string, string | undefined>>;

export interface UpdateSystem {
  platform: NodeJS.Platform;
  fetch: DiscoveryFetch;
  run: (command: string, args: string[], env: Environment) => Promise<number>;
  output: (command: string, args: string[]) => Promise<string | undefined>;
  serviceState: () => Promise<ServiceState>;
  serviceOutdated: () => Promise<boolean>;
}

interface UpdateOutput {
  env: Environment;
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const INSTALLER_ENVIRONMENT = {
  mode: 'GYBLOS_MODE',
  native: 'native',
  guided: 'GYBLOS_GUIDED',
} as const;

const STRICT_VALUES: readonly (string | undefined)[] = [
  undefined,
  '',
  ENVIRONMENT_SWITCH.off,
  ENVIRONMENT_SWITCH.on,
];

const RELEASE_ENVIRONMENT = [
  NODE_ENVIRONMENT.version,
  NODE_ENVIRONMENT.packaged,
  NODE_ENVIRONMENT.launcher,
  NODE_ENVIRONMENT.installedBy,
] as const;

export function defaultUpdateSystem(environment: Environment): UpdateSystem {
  const status = defaultStatusSystem();
  return {
    platform: process.platform,
    fetch: (input, init) => fetch(input, init),
    run: (command, args, childEnvironment) =>
      new Promise((resolve) => {
        const child = spawn(command, args, {
          stdio: 'inherit',
          env: childEnvironment,
        });
        child.on('error', () => resolve(EXIT.failure));
        child.on('exit', (code) => resolve(code ?? EXIT.failure));
      }),
    output: (command, args) =>
      new Promise((resolve) => {
        execFile(command, args, { encoding: 'utf8' }, (error, stdout) =>
          resolve(error ? undefined : stdout),
        );
      }),
    serviceState: () => serviceState(status, environment),
    serviceOutdated: () => legacyService(status),
  };
}

class UpdateRefused extends Error {}

async function download(system: UpdateSystem, name: string, into: string) {
  let text: string;
  try {
    const response = await system.fetch(`${UPDATE.downloadUrl}/${name}`, {
      signal: AbortSignal.timeout(UPDATE.downloadTimeoutMs),
    });
    const url = `${UPDATE.downloadUrl}/${name}`;
    if (!response.ok || new URL(response.url || url).protocol !== 'https:')
      throw new UpdateRefused(name);
    text = await boundedText(response, UPDATE.installerMaxBytes);
  } catch {
    throw new UpdateRefused(
      `could not download ${name} from the latest release; try again later.`,
    );
  }
  await writeFile(join(into, name), text);
  return text;
}

async function verifySignature(
  system: UpdateSystem,
  environment: Environment,
  path: string,
  say: (text: string) => void,
) {
  const version = await system.output('cosign', ['version']);
  const major = /^GitVersion:\s*v?(\d+)\./m.exec(version ?? '')?.[1];
  const usable = major !== undefined && Number(major) >= UPDATE.cosignMajor;
  if (!usable) {
    const why =
      version === undefined
        ? 'cosign is not installed, so the installer signature was not checked'
        : `cosign ${UPDATE.cosignMajor} or later is needed to check the installer signature; it was not checked`;
    if (environment[UPDATE.strictEnv] !== ENVIRONMENT_SWITCH.off)
      throw new UpdateRefused(
        `${why}, and an update needs a verified Gyblos release signature; install cosign ${UPDATE.cosignMajor} or later, or set ${UPDATE.strictEnv}=0 to update without it; nothing was changed.`,
      );
    say(`${why}.\n`);
    return;
  }
  const code = await system.run(
    'cosign',
    [
      'verify-blob',
      path,
      '--bundle',
      `${path}.sigstore.json`,
      '--certificate-identity-regexp',
      UPDATE.signatureIdentity,
      '--certificate-oidc-issuer',
      UPDATE.signatureIssuer,
    ],
    environment,
  );
  if (code !== EXIT.ok)
    throw new UpdateRefused(
      'the downloaded installer signature did not verify as a Gyblos release; nothing was changed.',
    );
  say('Verified the Gyblos release signature of the installer.\n');
}

async function installedRelease(link: string | undefined) {
  if (!link) return undefined;
  try {
    return basename(await readlink(link));
  } catch {
    return undefined;
  }
}

async function homeNetwork(output: UpdateOutput) {
  return (await discoverySettings(output))?.network;
}

function npmVersion(listed: string | undefined) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(listed ?? '');
  } catch {
    return undefined;
  }
  let node: unknown = parsed;
  for (const key of ['dependencies', 'gyblos', 'version']) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key))
      return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return typeof node === 'string' ? node : undefined;
}

function installerRun(
  platform: NodeJS.Platform,
  path: string,
  network: SolanaNetwork | undefined,
) {
  const mainnet = network === SOLANA_NETWORKS.MAINNET;
  if (platform === 'win32')
    return {
      command: 'powershell.exe',
      args: [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path,
        ...(mainnet ? ['-Network', 'mainnet'] : []),
      ],
    };
  return {
    command: 'sh',
    args: [path, ...(mainnet ? ['--network', 'mainnet'] : [])],
  };
}

async function updatePackaged(
  output: UpdateOutput,
  system: UpdateSystem,
  latest: string,
  again: string,
) {
  const homeEnvironment = homeEnvironmentOf(output);
  const home = homeLayout(homeEnvironment).root;
  const link = packagedReleaseLink(homeEnvironment, system.platform);
  if (!(await installedRelease(link)))
    throw new UpdateRefused(
      `no packaged seller in GYBLOS_HOME to update; ${UPDATE_COMMANDS.seller} updates the seller installed by install.sh or install.ps1.`,
    );
  const installer = system.platform === 'win32' ? 'install.ps1' : 'install.sh';
  const work = await mkdtemp(join(tmpdir(), 'gyblos-update-'));
  try {
    const body = await download(system, installer, work);
    const sums = await download(system, `${installer}.sha256`, work);
    await download(system, `${installer}.sigstore.json`, work);
    const digest = createHash('sha256').update(body).digest('hex');
    if (sums.trim().split(/\s+/)[0] !== digest)
      throw new UpdateRefused(
        'the downloaded installer does not match its checksum; nothing was changed.',
      );
    const path = join(work, installer);
    await verifySignature(system, output.env, path, output.stdout);
    const installerEnvironment: Record<string, string | undefined> = {
      ...output.env,
      [HOME_ENVIRONMENT.product]: home,
      [INSTALLER_ENVIRONMENT.mode]: INSTALLER_ENVIRONMENT.native,
      [INSTALLER_ENVIRONMENT.guided]: ENVIRONMENT_SWITCH.off,
    };
    for (const name of RELEASE_ENVIRONMENT) delete installerEnvironment[name];
    const run = installerRun(system.platform, path, await homeNetwork(output));
    output.stdout(`Updating to v${latest}…\n`);
    if (
      (await system.run(run.command, run.args, installerEnvironment)) !==
      EXIT.ok
    )
      throw new UpdateRefused(
        `the installer stopped before the update finished; fix what it says, then run \`${again}\` again.`,
      );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  if (!(await installedRelease(link))?.startsWith(`gyblos-${latest}-`))
    throw new UpdateRefused(
      `v${latest} is not the installed release after the update; run \`${again}\` again.`,
    );
}

async function updateNpm(
  output: UpdateOutput,
  system: UpdateSystem,
  latest: string,
  again: string,
) {
  const service = await system.serviceState();
  output.stdout(`Updating to v${latest}…\n`);
  if (
    (await system.run(
      'npm',
      ['install', '-g', `gyblos@${latest}`],
      output.env,
    )) !== EXIT.ok
  )
    throw new UpdateRefused(
      `npm could not install gyblos@${latest}; fix what it says, then run \`${again}\` again.`,
    );
  const listed = await system.output('npm', [
    'ls',
    '-g',
    'gyblos',
    '--depth=0',
    '--json',
  ]);
  if (npmVersion(listed) !== latest)
    throw new UpdateRefused(
      `npm does not list gyblos@${latest} as installed; run \`${again}\` again.`,
    );
  if (service !== SERVICE_STATES.ACTIVE && service !== SERVICE_STATES.INACTIVE)
    return;
  if (await system.serviceOutdated())
    throw new UpdateRefused(
      `v${latest} is installed, but the seller service definition is outdated or unreadable; reinstall it with \`gyblos seller service uninstall\`, then \`gyblos seller service install\`, repeating any \`--memory\` or \`--cpu\` you installed it with.`,
    );
  if (
    (await system.run(
      'gyblos',
      ['seller', 'service', SERVICE_COMMANDS.RESTART],
      output.env,
    )) !== EXIT.ok
  )
    throw new UpdateRefused(
      `v${latest} is installed, but the seller service did not restart; run \`gyblos seller service restart\`.`,
    );
}

export async function updateCommand(
  role: HomeRole,
  args: readonly string[],
  output: UpdateOutput,
  system: UpdateSystem = defaultUpdateSystem(output.env),
) {
  const command = UPDATE_COMMANDS[role];
  const fail = (text: string) => {
    output.stderr(`${command}: ${text}\n`);
    return EXIT.failure;
  };
  if (args.length) return fail(`takes no arguments. Usage: ${command}`);
  const mode = runMode(output.env);
  const current = output.env[UPDATE.versionEnv];
  if (mode === RUN_MODES.SOURCE || !current)
    return fail(
      'this gyblos runs from a source checkout; update it with git (`git pull`, then `pnpm install`).',
    );
  if (mode === RUN_MODES.CONTAINER)
    return fail(
      `the seller image is updated from the host, not from inside its container. On the host, ${containerUpdate(
        await homeNetwork(output),
      )}.`,
    );
  const npm = output.env[NODE_ENVIRONMENT.installedBy] === INSTALLERS.npm;
  if (npm && system.platform === 'win32')
    return fail(
      `Windows keeps a running gyblos locked, so npm cannot replace it from inside gyblos. Instead, ${WINDOWS_NPM_STEPS}.`,
    );
  if (!STRICT_VALUES.includes(output.env[UPDATE.strictEnv]))
    return fail(`${UPDATE.strictEnv} must be 0 or 1 (unset means 1).`);
  const latest = await latestRelease(system.fetch);
  if (!latest)
    return fail('could not read the latest release; try again later.');
  if (!newerVersion(latest, current)) {
    output.stdout(`gyblos is up to date (v${current}).\n`);
    return EXIT.ok;
  }
  try {
    if (npm) await updateNpm(output, system, latest, command);
    else await updatePackaged(output, system, latest, command);
  } catch (error) {
    if (error instanceof UpdateRefused) return fail(error.message);
    throw error;
  }
  output.stdout(`Updated to v${latest}.\n`);
  return EXIT.ok;
}
