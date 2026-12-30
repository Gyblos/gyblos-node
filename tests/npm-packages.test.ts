// Owns the npm packages of the packaged seller: `gyblos` names one optional `@gyblos/seller-<target>` per
// platform at the same version, each platform package is the native archive without node_modules (npm
// installs the pinned iroh binding instead), and the wrapper starts this machine's seller, says so when
// its package is missing, and marks npm as the installer for update notices. The service refuses an npx
// cache. Built for this machine with its own Node; offline.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { RUN_MODES } from '@gyblos/config';
import { updateNotice } from '@gyblos/node-app/cli-update';

import {
  defaultServiceSystem,
  serviceCommand,
} from '../apps/node/src/cli-service';
import { hostTarget, lockedPackage, NATIVE } from '../tooling/native-build';
import {
  buildNpmPackages,
  NPM,
  npmInvocation,
  platformPackage,
  wrapperScript,
} from '../tooling/npm-packages';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';
import { PACKAGED_VERSION, sharedNativeBuild } from './support/packaged-seller';

const run = promisify(execFile);
const VERSION = PACKAGED_VERSION;

void test('the npm pack step runs npm-cli.js through node on Windows, without a shell, where npm itself is not an executable', () => {
  const node = 'C:\\hostedtoolcache\\node\\24.22.1\\x64\\node.exe';
  assert.deepEqual(
    npmInvocation('win32', ['pack', '--pack-destination', 'C:\\out dir'], node),
    {
      file: node,
      args: [
        'C:\\hostedtoolcache\\node\\24.22.1\\x64\\node_modules\\npm\\bin\\npm-cli.js',
        'pack',
        '--pack-destination',
        'C:\\out dir',
      ],
    },
  );
  assert.deepEqual(
    npmInvocation(
      'linux',
      ['pack', '--pack-destination', 'out dir'],
      '/usr/bin/node',
    ),
    { file: 'npm', args: ['pack', '--pack-destination', 'out dir'] },
  );
});

void test(
  'npm packages: the wrapper runs this machine’s packaged seller from a global install',
  { skip: hostTarget() === undefined },
  async () => {
    const target = hostTarget()!;
    const root = await mkdtemp(join(tmpdir(), 'gyblos-npm-test-'));
    try {
      const archives = join(root, 'native');
      await sharedNativeBuild({
        version: VERSION,
        target,
        out: archives,
        node: process.execPath,
      });
      // Relative paths, as the release passes them: npm pack runs inside each package.
      const cwd = process.cwd();
      process.chdir(root);
      let tarballs: string[];
      try {
        tarballs = await buildNpmPackages({
          version: VERSION,
          targets: [target],
          archives: 'native',
          out: 'npm',
        });
      } finally {
        process.chdir(cwd);
      }
      assert.equal(tarballs.length, 2);
      // Only the tarballs are left.
      assert.deepEqual(
        (await readdir(join(root, 'npm'))).filter(
          (name) => !name.endsWith('.tgz'),
        ),
        [],
      );
      // A global install's layout: each tarball unpacked under node_modules, the binding as npm would add it.
      const modules = join(root, 'prefix/lib/node_modules');
      const unpack = async (tarball: string, name: string) => {
        await mkdir(join(modules, name), { recursive: true });
        await run('tar', [
          '-xzf',
          tarball,
          '-C',
          join(modules, name),
          '--strip-components=1',
        ]);
      };
      await unpack(tarballs[0]!, platformPackage(target));
      await unpack(tarballs[1]!, NPM.main);
      const main = JSON.parse(
        await readFile(join(modules, NPM.main, 'package.json'), 'utf8'),
      ) as {
        optionalDependencies: Record<string, string>;
        bin: Record<string, string>;
        homepage: string;
      };
      assert.equal(main.homepage, 'https://gyblos.tech');
      assert.deepEqual(main.optionalDependencies, {
        [platformPackage(target)]: VERSION,
      });
      assert.deepEqual(main.bin, { gyblos: 'bin/gyblos.js' });
      const platform = JSON.parse(
        await readFile(
          join(modules, platformPackage(target), 'package.json'),
          'utf8',
        ),
      ) as {
        dependencies?: Record<string, string>;
        optionalDependencies: Record<string, string>;
        files: string[];
        homepage: string;
      };
      assert.equal(platform.homepage, 'https://gyblos.tech');
      assert.equal(platform.dependencies?.[NATIVE.irohPackage], undefined);
      assert.deepEqual(platform.optionalDependencies, {
        [NATIVE.irohPackage]: (await lockedPackage('iroh')).version,
      });
      await offlineInstall(root, tarballs);
      assert.deepEqual(platform.files, ['bin', 'lib', 'runtime', 'LICENSE']);
      await assert.rejects(
        readFile(
          join(
            modules,
            platformPackage(target),
            'lib/node_modules/@number0/iroh/package.json',
          ),
        ),
      );
      const require = createRequire(
        join(REPOSITORY_ROOT, 'packages/transport-iroh/package.json'),
      );
      const loader = dirname(
        require.resolve(`${NATIVE.irohPackage}/package.json`),
      );
      await cp(loader, join(modules, NATIVE.irohPackage), {
        recursive: true,
        dereference: true,
      });
      const binding = dirname(
        createRequire(join(loader, 'index.js')).resolve(
          `@number0/${NATIVE.targets[target].iroh}/package.json`,
        ),
      );
      await cp(
        binding,
        join(modules, '@number0', NATIVE.targets[target].iroh),
        {
          recursive: true,
          dereference: true,
        },
      );
      const account = join(root, 'account');
      const gyblos = (...args: string[]) =>
        run(
          process.execPath,
          [join(modules, NPM.main, 'bin/gyblos.js'), ...args],
          {
            cwd: root,
            env: {
              HOME: account,
              PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
            },
          },
        ).then(
          (result) => ({
            code: 0,
            stdout: result.stdout,
            stderr: result.stderr,
          }),
          (error: { code: number; stdout: string; stderr: string }) => error,
        );
      assert.equal((await gyblos('--version')).stdout, `${VERSION}\n`);
      const setup = await gyblos(
        'setup',
        '--role',
        'seller',
        '--mint',
        '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
      );
      assert.equal(setup.code, 0, setup.stderr);
      assert.match(setup.stdout, /"nodeId":"[0-9a-f]{64}"/);
      await rm(join(modules, '@gyblos'), { recursive: true, force: true });
      const missing = await gyblos('--version');
      assert.equal(missing.code, 1);
      assert.match(
        missing.stderr,
        /seller-.* is missing: reinstall with optional dependencies/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

async function offlineInstall(root: string, tarballs: string[]) {
  const prefix = join(root, 'https');
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: root,
    USERPROFILE: root,
    GYBLOS_UPDATE_CHECK: '0',
    TEMP: root,
    TMP: root,
    GYBLOS_HOME: join(root, 'home'),
    GYBLOS_LAB_HOME: join(root, 'lab'),
  };
  const install = npmInvocation(
    process.platform,
    [
      'install',
      '--global',
      '--offline',
      '--omit=optional',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--prefix',
      prefix,
      '--cache',
      join(root, 'cache'),
      ...tarballs,
    ],
    process.execPath,
  );
  await run(install.file, install.args, { env, cwd: root });
  const modules = join(
    prefix,
    process.platform === 'win32' ? '' : 'lib',
    'node_modules',
  );
  const cli = join(modules, NPM.main, 'bin/gyblos.js');
  const target = hostTarget()!;
  const require = createRequire(
    join(modules, platformPackage(target), NATIVE.bundle),
  );
  assert.throws(() => require.resolve(NATIVE.irohPackage), {
    code: 'MODULE_NOT_FOUND',
  });
  const result = await run(process.execPath, [cli, '--help'], {
    cwd: root,
    env,
  });
  assert.match(result.stdout, /gyblos/);
}

void test('npm installs and Windows installs are both updated with npm, and a service never runs from the npx cache', async () => {
  const environment = {
    GYBLOS_VERSION: '0.1.0-beta.5',
    GYBLOS_INSTALLED_BY: 'npm',
  };
  const newer = async () =>
    new Response(JSON.stringify({ tag_name: 'v0.1.0-beta.7' }), {
      status: 200,
    });
  assert.match(
    (await updateNotice(environment, newer, RUN_MODES.PACKAGED)) ?? '',
    /run `gyblos seller update`/,
  );
  assert.match(
    (await updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      newer,
      RUN_MODES.PACKAGED,
    )) ?? '',
    /run `gyblos seller update`/,
  );
  assert.match(
    (await updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      newer,
      RUN_MODES.PACKAGED,
      'win32',
    )) ?? '',
    /npm install -g gyblos@latest/,
  );
  assert.match(
    (await updateNotice(environment, newer, RUN_MODES.PACKAGED, 'win32')) ?? '',
    /npm install -g gyblos@latest/,
  );
  const npx = defaultServiceSystem({
    GYBLOS_PACKAGED: '1',
    GYBLOS_LAUNCHER:
      '/home/ana/.npm/_npx/1a2b/node_modules/@gyblos/seller-linux-x64/bin/gyblos',
  });
  let stderr = '';
  const code = await serviceCommand(
    'install',
    { dryRun: true },
    {
      env: { GYBLOS_HOME: '/home/ana/.gyblos' },
      cwd: '/home/ana',
      stdout: () => {},
      stderr: (text) => {
        stderr += text;
      },
    },
    { ...npx, platform: 'linux', uid: 1000, accountHome: '/home/ana' },
  );
  assert.notEqual(code, 0);
  assert.match(
    stderr,
    /SERVICE_EPHEMERAL_INSTALL: this gyblos runs from a temporary cache/,
  );
});

void test(
  'npm wrapper: a stop signal reaches the seller, and the seller’s signal is the wrapper’s',
  { skip: hostTarget() === undefined, timeout: 30_000 },
  async () => {
    const target = hostTarget()!;
    const root = await mkdtemp(join(tmpdir(), 'gyblos-npm-signal-'));
    try {
      const modules = join(root, 'node_modules');
      const seller = join(modules, platformPackage(target));
      await mkdir(join(seller, 'bin'), { recursive: true });
      await writeFile(
        join(seller, 'package.json'),
        JSON.stringify({ name: platformPackage(target), version: VERSION }),
      );
      // A seller that records the signal it got, then stops by it. Node, not sh: a shell started with a
      // signal ignored (as CI may start it) can never trap that signal.
      await writeFile(
        join(seller, 'bin/gyblos'),
        `#!${process.execPath}\nconst { writeFileSync } = require('node:fs');\nfor (const signal of ['SIGINT', 'SIGTERM'])\n  process.on(signal, () => {\n    writeFileSync(${JSON.stringify(join(root, 'signal'))}, 'got-' + signal);\n    process.removeAllListeners(signal);\n    process.kill(process.pid, signal);\n  });\nprocess.stdout.write('ready\\n');\nsetInterval(() => {}, 1000);\n`,
      );
      await chmod(join(seller, 'bin/gyblos'), 0o755);
      const wrapper = join(modules, NPM.main, 'bin/gyblos.js');
      await mkdir(dirname(wrapper), { recursive: true });
      await writeFile(wrapper, wrapperScript(VERSION));
      for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        const child = spawn(process.execPath, [wrapper], {
          stdio: ['ignore', 'pipe', 'inherit'],
        });
        await new Promise((ready) => child.stdout.once('data', ready));
        child.kill(signal);
        const [, ended] = (await once(child, 'exit')) as [
          number | null,
          string,
        ];
        assert.equal(ended, signal);
        assert.equal(
          await readFile(join(root, 'signal'), 'utf8'),
          `got-${signal}`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
