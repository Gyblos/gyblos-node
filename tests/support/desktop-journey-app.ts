import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { build, type BuildOptions } from 'esbuild';

import { DESKTOP_CJS_DEFINE } from '../../apps/desktop/scripts/constants';
import { cliE2eLock } from './cli-e2e-port';
import { cliE2eUntil } from './cli-e2e-wait';
import {
  JOURNEY_COMMANDS,
  JOURNEY_ENV,
  JOURNEY_TIMES,
  type JourneyCommand,
  type JourneyRoutes,
  type JourneyState,
} from './desktop-journey-constants';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const DESKTOP = join(REPOSITORY, 'apps/desktop');
const SUPPORT = join(REPOSITORY, 'tests/support');
const BUILDS = join(DESKTOP, 'node_modules/.cache/gyblos-desktop-journey');
const BUILD_LOCK = join(tmpdir(), 'gyblos-desktop-journey-build');
const BUILD_MS = 300_000;
const REPLY_MS = 30_000;
const REPEAT_MS = 5_000;
const OUTPUT = 2_000;
const QUIT_MS = 30_000;
const WINDOW_MS = 120_000;

function electronDirectory() {
  const path = dirname(
    createRequire(join(DESKTOP, 'package.json')).resolve(
      'electron/package.json',
    ),
  );
  return join(path, 'dist');
}

export const journeyElectronInstalled = () => existsSync(electronDirectory());

async function backgroundElectron(directory: string) {
  if (process.platform !== 'darwin')
    return join(electronDirectory(), 'electron');
  const bundle = join(directory, 'Electron.app');
  await cp(join(electronDirectory(), 'Electron.app'), bundle, {
    recursive: true,
    verbatimSymlinks: true,
    mode: 2,
  });
  execFileSync('/usr/bin/plutil', [
    '-replace',
    'LSUIElement',
    '-bool',
    'YES',
    join(bundle, 'Contents/Info.plist'),
  ]);
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle], {
    stdio: 'ignore',
  });
  return join(bundle, 'Contents/MacOS/Electron');
}

async function desktopBuild(directory: string) {
  await cliE2eUntil(
    async () => (await cliE2eLock(BUILD_LOCK)) || undefined,
    () => undefined,
    'another journey builds the app',
    BUILD_MS,
  );
  try {
    execFileSync('pnpm', ['--filter', '@gyblos/desktop', 'build'], {
      cwd: REPOSITORY,
      stdio: 'ignore',
    });
    await cp(join(DESKTOP, 'dist'), directory, { recursive: true });
  } finally {
    await rm(BUILD_LOCK, { force: true });
  }
}

async function buildJourney() {
  await mkdir(BUILDS, { recursive: true });
  const directory = await mkdtemp(join(BUILDS, 'app-'));
  process.once('exit', () =>
    rmSync(directory, { recursive: true, force: true }),
  );
  await desktopBuild(directory);
  const shared = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    define: DESKTOP_CJS_DEFINE,
    external: ['electron', '@number0/iroh'],
    absWorkingDir: DESKTOP,
  } satisfies BuildOptions;
  await build({
    ...shared,
    entryPoints: [join(SUPPORT, 'desktop-journey-main.ts')],
    outfile: join(directory, 'journey/main.cjs'),
  });
  await build({
    ...shared,
    entryPoints: [join(REPOSITORY, 'apps/buyer/src/desktop-worker.ts')],
    inject: [join(SUPPORT, 'desktop-journey-worker.ts')],
    outfile: join(directory, 'journey/buyer-service.cjs'),
    footer: { js: 'void module.exports.startBuyerWorker();' },
    plugins: [
      {
        name: 'journey-endpoint',
        setup(plugin) {
          plugin.onResolve(
            { filter: /^@gyblos\/transport-iroh\/endpoint$/ },
            ({ importer }) =>
              importer.endsWith('cli-e2e-endpoint.ts')
                ? undefined
                : { path: join(SUPPORT, 'desktop-journey-endpoint.ts') },
          );
          plugin.onResolve(
            { filter: /^@gyblos\/node\/artifacts$/ },
            ({ importer }) =>
              importer.endsWith('session-meters.ts')
                ? { path: join(SUPPORT, 'desktop-journey-tokenizer.ts') }
                : undefined,
          );
        },
      },
    ],
  });
  return {
    electron: await backgroundElectron(directory),
    main: join(directory, 'journey/main.cjs'),
    dist: directory,
  };
}
export type JourneyBuild = Awaited<ReturnType<typeof buildJourney>>;
let built: Promise<JourneyBuild> | undefined;
export const buildJourneyApp = () => (built ??= buildJourney());

export interface JourneyLaunch {
  build: JourneyBuild;
  root: string;
  routes: JourneyRoutes;
  issuer: string;
  port: number;
  peers: string;
  clock: string;
}

function channel(child: ChildProcess) {
  let sequence = 0;
  const waiting = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  child.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null) return;
    const reply = new Map<string, unknown>(Object.entries(message));
    const id = Number(reply.get('id'));
    const pending = waiting.get(id);
    waiting.delete(id);
    if (reply.has('error'))
      pending?.reject(new Error(String(reply.get('error'))));
    else pending?.resolve(reply.get('result'));
  });
  child.once('exit', () => {
    for (const pending of waiting.values())
      pending.reject(new Error('The app exited.'));
    waiting.clear();
  });
  return (command: JourneyCommand) =>
    new Promise<unknown>((resolve, reject) => {
      if (!child.connected) {
        reject(new Error('The app exited.'));
        return;
      }
      const id = ++sequence;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`The app did not answer ${command.kind}.`));
      }, REPLY_MS);
      waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.send({ id, command }, (error) => {
        if (error) waiting.get(id)?.reject(error);
      });
    });
}

async function evaluateIn(send: ReturnType<typeof channel>, code: string) {
  const command = { kind: JOURNEY_COMMANDS.EVALUATE, code };
  const began = Date.now();
  const first = send(command).then((value) => ({ value, repeated: false }));
  const waited = delay(REPEAT_MS, undefined, { ref: false });
  const early = await Promise.race([first, waited]);
  if (early) return early.value;
  const second = send(command).then((value) => ({ value, repeated: true }));
  const reply = await Promise.any([first, second]).catch(() => first);
  process.stdout.write(
    `# page: no reply for ${REPEAT_MS} ms, then ${reply.repeated ? 'only the second' : 'the first'} request was answered at ${Date.now() - began} ms, machine load ${Math.round(loadavg()[0]!)}\n`,
  );
  return reply.value;
}

async function windowReady(
  child: ChildProcess,
  send: ReturnType<typeof channel>,
) {
  const end = Date.now() + WINDOW_MS;
  let last = 'nothing was read';
  while (Date.now() < end && child.connected) {
    const ready = await send({
      kind: JOURNEY_COMMANDS.EVALUATE,
      code: "document.readyState + ' ' + document.body.innerText.length",
    }).catch(String);
    last = String(ready);
    if (/^complete [1-9]/.test(last)) return;
    await delay(JOURNEY_TIMES.pollMs);
  }
  const state = await send({ kind: JOURNEY_COMMANDS.STATE }).catch(String);
  throw new Error(
    `${last}, machine load ${Math.round(loadavg()[0]!)}, ${JSON.stringify(state)}`,
  );
}

export async function launchJourneyApp(options: JourneyLaunch) {
  const root = await realpath(options.root);
  const temporary = join(root, 'tmp');
  await mkdir(temporary, { recursive: true, mode: 0o700 });
  const blocked = join(root, 'blocked.log');
  const child = spawn(
    options.build.electron,
    [
      options.build.main,
      `--user-data-dir=${join(root, 'chromium')}`,
      '--use-mock-keychain',
      ...(process.platform === 'linux' ? ['--disable-gpu'] : []),
    ],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        PATH: process.env.PATH,
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY,
        HOME: root,
        CFFIXED_USER_HOME: root,
        TMPDIR: temporary,
        GYBLOS_UPDATE_CHECK: '0',
        [JOURNEY_ENV.root]: root,
        [JOURNEY_ENV.dist]: options.build.dist,
        [JOURNEY_ENV.routes]: JSON.stringify(options.routes),
        [JOURNEY_ENV.issuer]: options.issuer,
        [JOURNEY_ENV.port]: String(options.port),
        [JOURNEY_ENV.peers]: options.peers,
        [JOURNEY_ENV.blocked]: blocked,
        [JOURNEY_ENV.clock]: options.clock,
      },
    },
  );
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (part: Buffer) => (output += part.toString('utf8')));
  const exited = once(child, 'exit');
  const send = channel(child);
  await windowReady(child, send).catch((error: unknown) => {
    child.kill('SIGKILL');
    throw new Error(
      `The app opened no window (${String(error)}): ${output.slice(-OUTPUT)}`,
    );
  });
  return {
    send,
    output: () => output,
    running: () => child.exitCode === null && child.signalCode === null,
    evaluate: (code: string) => evaluateIn(send, code),
    state: async () =>
      (await send({ kind: JOURNEY_COMMANDS.STATE })) as JourneyState,
    blocked: () => readFile(blocked, 'utf8').catch(() => ''),
    async quit() {
      await send({ kind: JOURNEY_COMMANDS.QUIT }).catch(() => undefined);
      const timer = setTimeout(() => child.kill('SIGKILL'), QUIT_MS);
      await exited;
      clearTimeout(timer);
      return child.signalCode === null;
    },
    async kill() {
      child.kill('SIGKILL');
      await exited;
    },
  };
}
export type JourneyApp = Awaited<ReturnType<typeof launchJourneyApp>>;
