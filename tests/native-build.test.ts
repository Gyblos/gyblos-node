// Owns the packaged release as a seller receives it, built for this machine with its own Node: the archive
// unpacks to a launcher that works through a ~/.local/bin link, keeps everything in ~/.gyblos, and runs
// init, setup and doctor without a checkout, pnpm or the network. Other targets download pinned inputs and
// are built by the release workflow.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  archiveName,
  hostTarget,
  lockedPackage,
  NATIVE,
  nativeLayout,
  TAR,
} from '../tooling/native-build';
import { windowsLauncherScript } from '../tooling/native-launchers';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';
import { PACKAGED_VERSION, sharedNativeBuild } from './support/packaged-seller';

const run = promisify(execFile);
const VERSION = PACKAGED_VERSION;
// A devnet mint address; setup only records it.
const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

void test('every native target pins its iroh binding in the lockfile', async () => {
  for (const target of Object.values(NATIVE.targets)) {
    const locked = await lockedPackage(target.iroh);
    assert.match(locked.version, /^\d+\.\d+\.\d+$/);
    assert.match(locked.sha512, /^[A-Za-z0-9+/]+=*$/);
    assert.match(target.nodeSha256, /^[0-9a-f]{64}$/);
  }
});

void test('the Windows launcher runs its own node.exe with the package’s environment, in CRLF lines', () => {
  assert.deepEqual(nativeLayout('win32-x64'), {
    launcher: 'bin/gyblos.cmd',
    runtime: 'runtime/node.exe',
  });
  assert.deepEqual(nativeLayout('linux-x64'), {
    launcher: 'bin/gyblos',
    runtime: 'runtime/node',
  });
  const script = windowsLauncherScript(VERSION);
  assert.ok(
    script
      .split('\n')
      .slice(0, -1)
      .every((line) => line.endsWith('\r')),
  );
  const lines = script.split('\r\n');
  for (const line of [
    'set "GYBLOS_PACKAGED=1"',
    'set "GYBLOS_LAUNCHER=%~f0"',
    `set "GYBLOS_VERSION=${VERSION}"`,
    'set "GYBLOS_CONTAINER="',
    'set "NODE_OPTIONS="',
    '"%~dp0..\\runtime\\node.exe" "%~dp0..\\lib\\gyblos.mjs" %*',
    'exit /b %ERRORLEVEL%',
  ])
    assert.ok(lines.includes(line), line);
});

void test(
  'the packaged seller runs init, setup and doctor from ~/.gyblos through a linked launcher',
  { skip: hostTarget() === undefined || process.platform === 'win32' },
  async () => {
    const target = hostTarget()!;
    const root = await mkdtemp(join(tmpdir(), 'gyblos-native-test-'));
    try {
      const built = await sharedNativeBuild({
        version: VERSION,
        target,
        out: join(root, 'out'),
        node: process.execPath,
      });
      assert.equal(
        built.archive,
        join(root, 'out', archiveName(VERSION, target)),
      );
      assert.match(
        await readFile(`${built.archive}.sha256`, 'utf8'),
        new RegExp(`^${built.sha256}  ${archiveName(VERSION, target)}\\n$`),
      );
      const account = join(root, 'account');
      const app = join(account, '.gyblos/app');
      await mkdir(join(account, '.local/bin'), { recursive: true });
      await mkdir(app, { recursive: true });
      await run('tar', ['-xzf', built.archive, '-C', app]);
      const installed = join(app, `gyblos-${VERSION}-${target}`);
      await symlink(installed, join(app, 'current'));
      const link = join(account, '.local/bin/gyblos');
      await symlink(join(app, 'current', NATIVE.launcher), link);
      const gyblos = (...args: string[]) =>
        run(link, args, {
          cwd: root,
          // A container flag, CDPATH and Node variables from the caller's shell change nothing.
          env: {
            HOME: account,
            PATH: '/usr/bin:/bin',
            GYBLOS_CONTAINER: '1',
            GYBLOS_UPDATE_CHECK: '0',
            CDPATH: root,
            NODE_OPTIONS: '--no-such-option',
          },
        }).then(
          (result) => ({
            code: 0,
            stdout: result.stdout,
            stderr: result.stderr,
          }),
          (error: { code: number; stdout: string; stderr: string }) => error,
        );

      assert.equal((await gyblos('--version')).stdout, `${VERSION}\n`);
      // Only what runs is shipped: no binding sources, and the bundle's license notices.
      const irohFiles = await readdir(
        join(installed, 'lib/node_modules/@number0/iroh'),
      );
      assert.ok(!irohFiles.includes('src') && irohFiles.includes('index.js'));
      await readFile(join(installed, 'lib/gyblos.mjs.LEGAL.txt'), 'utf8');
      const init = await gyblos('seller', 'init');
      assert.match(init.stdout, /`gyblos doctor`/);
      const setup = await gyblos('setup', '--role', 'seller', '--mint', MINT);
      const role = JSON.parse(setup.stdout) as { nodeId: string };
      assert.match(role.nodeId, /^[0-9a-f]{64}$/);
      const doctor = await gyblos('doctor');
      assert.equal(doctor.code, 1);
      assert.match(doctor.stdout, /OK\s+role/);
      assert.match(doctor.stdout, /run `gyblos tokenizer`/);
      assert.ok(doctor.stdout.includes(role.nodeId));
      const buyerHelp = await gyblos('buyer', '--help');
      assert.equal(buyerHelp.code, 0);
      assert.match(buyerHelp.stdout, /^Usage: gyblos buyer <command>/);
      const buyerStart = await gyblos('buyer', 'start');
      assert.equal(buyerStart.code, 1);
      assert.match(
        buyerStart.stderr,
        /^No buyer settings found in this home\. Run `gyblos buyer init` first\. It keeps a wallet and payment records that are already here\.$/m,
      );
      const buyerInit = await gyblos('buyer', 'init');
      assert.equal(buyerInit.code, 1);
      assert.match(
        buyerInit.stderr,
        /gyblos buyer init needs an interactive terminal/,
      );
      // Everything stays in ~/.gyblos: nothing in the working directory.
      assert.deepEqual((await readdir(root)).sort(), ['account', 'out']);
      assert.deepEqual((await readdir(join(account, '.gyblos'))).sort(), [
        'app',
        'config.toml',
        'seller',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

void test('the CLI runtime workspaces use an optional, lockfile-pinned Iroh SDK', async () => {
  const { version } = await lockedPackage('iroh');
  for (const folder of [
    '.',
    'packages/node',
    'packages/buyer',
    'packages/transport-iroh',
  ]) {
    const pkg = JSON.parse(
      await readFile(join(REPOSITORY_ROOT, folder, 'package.json'), 'utf8'),
    );
    assert.equal(pkg.dependencies?.[NATIVE.irohPackage], undefined, folder);
    assert.equal(
      pkg.optionalDependencies?.[NATIVE.irohPackage],
      version,
      folder,
    );
  }
});

void test(
  'a native --without-iroh archive starts with its own runtime and no SDK or binding',
  { skip: hostTarget() === undefined },
  async (t) => {
    const target = hostTarget()!;
    const folder = await mkdtemp(join(tmpdir(), 'gyblos-native-https-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const env = {
      PATH: process.env.PATH,
      HOME: folder,
      SystemRoot: process.env.SystemRoot,
      TEMP: folder,
      TMP: folder,
      GYBLOS_UPDATE_CHECK: '0',
      GYBLOS_HOME: join(folder, 'home'),
      GYBLOS_LAB_HOME: join(folder, 'lab'),
    };
    await run(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(REPOSITORY_ROOT, 'tooling/native-build-cli.ts'),
        '--version',
        VERSION,
        '--target',
        target,
        '--node',
        process.execPath,
        '--without-iroh',
      ],
      { env, cwd: folder },
    );
    const filename = archiveName(VERSION, target);
    await assert.rejects(readFile(join(folder, 'dist/native', filename)), {
      code: 'ENOENT',
    });
    const packed = join(folder, 'dist/native-https', filename);
    const { stdout } = await run(TAR, ['-tzf', packed]);
    assert.doesNotMatch(stdout, /node_modules|\.node$/m);
    const app = join(folder, 'app');
    await mkdir(app);
    await run(TAR, ['-xzf', packed, '-C', app, '--strip-components=1']);
    const layout = nativeLayout(target);
    const cli = join(app, layout.launcher);
    const invoke = (arg: string) =>
      process.platform === 'win32'
        ? run(join(app, layout.runtime), [join(app, NATIVE.bundle), arg], {
            cwd: folder,
            env: {
              ...env,
              GYBLOS_PACKAGED: '1',
              GYBLOS_VERSION: VERSION,
              GYBLOS_LAUNCHER: cli,
            },
          })
        : run(cli, [arg], { env, cwd: folder });
    const version = await invoke('--version');
    assert.equal(version.stdout, VERSION + '\n');
    const help = await invoke('--help');
    assert.match(help.stdout, /gyblos/);
  },
);
