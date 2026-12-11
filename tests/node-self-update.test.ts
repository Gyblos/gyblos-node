import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { RUN_MODES } from '@gyblos/config';
import { updateCommand } from '@gyblos/node-app/cli-self-update';
import {
  UPDATE,
  UPDATE_COMMANDS,
  updateAdvice,
  updateNotice,
  WINDOWS_NPM_STEPS,
} from '@gyblos/node-app/cli-update';
import { legacyService } from '@gyblos/node-app/status-system';

import {
  CURRENT,
  fake,
  KEY,
  LATEST,
  localAppData,
  released,
  switchCurrent,
  windowsProgram,
  withHome,
} from './support/self-update-fixture';

void test('the update notice names the one update command for every install it can update', async () => {
  const newer = async () =>
    new Response(JSON.stringify({ tag_name: `v${LATEST}` }));
  const notice = (
    environment: Record<string, string>,
    platform: NodeJS.Platform,
    role: 'seller' | 'buyer' = 'seller',
  ) =>
    role === 'seller'
      ? updateNotice(
          { GYBLOS_VERSION: CURRENT, ...environment },
          newer,
          RUN_MODES.PACKAGED,
          platform,
        )
      : updateAdvice(
          LATEST,
          CURRENT,
          { GYBLOS_VERSION: CURRENT, ...environment },
          RUN_MODES.PACKAGED,
          platform,
          undefined,
          role,
        );
  for (const platform of ['linux', 'darwin', 'win32'] as const)
    assert.equal(
      await notice({}, platform),
      `v${LATEST} is available (this seller runs v${CURRENT}); run \`gyblos seller update\`.`,
    );
  for (const platform of ['linux', 'darwin'] as const)
    assert.equal(
      await notice({ GYBLOS_INSTALLED_BY: 'npm' }, platform, 'buyer'),
      `v${LATEST} is available (this buyer runs v${CURRENT}); run \`gyblos buyer update\`.`,
    );
  assert.equal(
    await notice({ GYBLOS_INSTALLED_BY: 'npm' }, 'win32', 'buyer'),
    `v${LATEST} is available (this buyer runs v${CURRENT}); ${WINDOWS_NPM_STEPS}.`,
  );
  assert.match(
    (await updateNotice(
      { GYBLOS_VERSION: CURRENT },
      newer,
      RUN_MODES.CONTAINER,
      'linux',
      Promise.resolve('mainnet'),
    )) ?? '',
    /run `sh install\.sh --network mainnet update` where you installed the seller/,
  );
  assert.deepEqual(UPDATE_COMMANDS, {
    seller: 'gyblos seller update',
    buyer: 'gyblos buyer update',
  });
});

void test('seller update runs the checked latest installer for the same home and network, and the keys survive', () =>
  withHome(
    async (home, output) => {
      const update = fake({ cosign: '3.0.2', onRun: switchCurrent(home) });
      const code = await updateCommand(
        'seller',
        [],
        {
          env: released(home, { GYBLOS_INSTALLED_BY: '' }),
          cwd: home,
          ...output,
        },
        update.system,
      );
      assert.equal(code, 0, output.err.join(''));
      const [verify, install, ...rest] = update.runs;
      assert.equal(rest.length, 0);
      assert.equal(verify!.command, 'cosign');
      assert.deepEqual(verify!.args.slice(0, 1), ['verify-blob']);
      assert.ok(verify!.args.includes(UPDATE.signatureIdentity));
      assert.ok(verify!.args.includes(UPDATE.signatureIssuer));
      assert.equal(install!.command, 'sh');
      assert.match(install!.args[0]!, /install\.sh$/);
      assert.deepEqual(install!.args.slice(1), ['--network', 'mainnet']);
      assert.equal(install!.env.GYBLOS_HOME, home);
      assert.equal(install!.env.GYBLOS_MODE, 'native');
      assert.equal(install!.env.GYBLOS_GUIDED, '0');
      assert.equal(install!.env.GYBLOS_VERSION, undefined);
      assert.equal(install!.env.GYBLOS_PACKAGED, undefined);
      assert.ok(!update.runs.some((run) => run.args.includes('-v')));
      assert.match(
        output.out.join(''),
        new RegExp(`Updated to v${LATEST.replaceAll('.', '\\.')}`),
      );
      assert.equal(
        await readFile(join(home, 'seller', 'owner.json'), 'utf8'),
        KEY,
      );
    },
    { mainnet: true },
  ));

void test('seller update on Windows runs the checked install.ps1 for the same home', () =>
  withHome(
    async (home, output) => {
      const update = fake({
        platform: 'win32',
        onRun: switchCurrent(windowsProgram(home)),
      });
      const code = await updateCommand(
        'seller',
        [],
        {
          env: released(home, {
            LOCALAPPDATA: localAppData(home),
            GYBLOS_REQUIRE_SIGNATURE: '0',
          }),
          cwd: home,
          ...output,
        },
        update.system,
      );
      assert.equal(code, 0, output.err.join(''));
      assert.equal(update.runs.length, 1);
      const [install] = update.runs;
      assert.equal(install!.command, 'powershell.exe');
      assert.deepEqual(install!.args.slice(0, 4), [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
      ]);
      assert.match(install!.args[4]!, /install\.ps1$/);
      assert.equal(install!.args.length, 5);
      assert.equal(install!.env.GYBLOS_HOME, home);
      assert.match(
        output.out.join(''),
        /cosign is not installed, so the installer signature was not checked/,
      );
    },
    { windows: true },
  ));

void test('seller update changes nothing when the installer fails its checksum, its signature is required but unchecked, or no packaged seller is installed', async () => {
  for (const [options, env, reason] of [
    [{ checksum: 'f'.repeat(64) }, {}, /does not match its checksum/],
    [{}, { GYBLOS_REQUIRE_SIGNATURE: '1' }, /signature/],
    [{ cosign: '2.4.1' }, { GYBLOS_REQUIRE_SIGNATURE: '1' }, /signature/],
  ] as const)
    await withHome(async (home, output) => {
      const update = fake(options);
      const code = await updateCommand(
        'seller',
        [],
        { env: released(home, env), cwd: home, ...output },
        update.system,
      );
      assert.equal(code, 1);
      assert.match(output.err.join(''), reason);
      assert.deepEqual(update.runs, []);
      assert.equal(
        await readFile(join(home, 'seller', 'owner.json'), 'utf8'),
        KEY,
      );
    });
  await withHome(
    async (home, output) => {
      const update = fake();
      assert.equal(
        await updateCommand(
          'seller',
          [],
          { env: released(home), cwd: home, ...output },
          update.system,
        ),
        1,
      );
      assert.match(output.err.join(''), /no packaged seller/i);
      assert.deepEqual(update.runs, []);
    },
    { packaged: false },
  );
});

void test('seller update reports an installer that stopped or left the old release in place', async () => {
  for (const onRun of [async () => 1, async () => 0])
    await withHome(async (home, output) => {
      const update = fake({ onRun });
      assert.equal(
        await updateCommand(
          'seller',
          [],
          { env: released(home), cwd: home, ...output },
          update.system,
        ),
        1,
      );
      assert.match(output.err.join(''), /gyblos seller update/);
    });
});

void test('buyer update of an npm install runs npm for the latest version, confirms it and restarts an installed seller service', () =>
  withHome(async (home, output) => {
    const update = fake({ service: 'active' });
    const code = await updateCommand(
      'buyer',
      [],
      {
        env: released(home, { GYBLOS_INSTALLED_BY: 'npm' }),
        cwd: home,
        ...output,
      },
      update.system,
    );
    assert.equal(code, 0, output.err.join(''));
    assert.deepEqual(
      update.runs.map((run) => [run.command, ...run.args]),
      [
        ['npm', 'install', '-g', `gyblos@${LATEST}`],
        ['gyblos', 'seller', 'service', 'restart'],
      ],
    );
    assert.match(
      output.out.join(''),
      new RegExp(`Updated to v${LATEST.replaceAll('.', '\\.')}`),
    );
    assert.equal(
      await readFile(join(home, 'seller', 'owner.json'), 'utf8'),
      KEY,
    );
  }));

void test('an npm update with an outdated service says to reinstall it instead of restarting', () =>
  withHome(async (home, output) => {
    const accountHome = join(home, 'account');
    const unit = join(
      accountHome,
      '.config/systemd/user/gyblos-seller.service',
    );
    await mkdir(dirname(unit), { recursive: true });
    await writeFile(
      unit,
      'ExecStart="/opt/node24/bin/node" --import tsx apps/node/src/main.ts\n',
    );
    const update = fake({ service: 'active' });
    update.system.serviceOutdated = () =>
      legacyService({ platform: 'linux', uid: 1000, accountHome });
    const code = await updateCommand(
      'seller',
      [],
      {
        env: released(home, { GYBLOS_INSTALLED_BY: 'npm' }),
        cwd: home,
        ...output,
      },
      update.system,
    );
    assert.equal(code, 1);
    assert.deepEqual(
      update.runs.map((run) => [run.command, ...run.args]),
      [['npm', 'install', '-g', `gyblos@${LATEST}`]],
    );
    const error = output.err.join('');
    assert.match(
      error,
      new RegExp(`v${LATEST.replaceAll('.', '\\.')} is installed`),
    );
    assert.match(error, /seller service uninstall/);
    assert.match(error, /seller service install/);
    assert.match(error, /--memory/);
    assert.equal(error.includes('service restart'), false);
  }));

void test('an npm update without a service restarts nothing, and a version npm did not install fails', async () => {
  await withHome(async (home, output) => {
    const update = fake();
    assert.equal(
      await updateCommand(
        'seller',
        [],
        {
          env: released(home, { GYBLOS_INSTALLED_BY: 'npm' }),
          cwd: home,
          ...output,
        },
        update.system,
      ),
      0,
    );
    assert.deepEqual(
      update.runs.map((run) => run.command),
      ['npm'],
    );
  });
  await withHome(async (home, output) => {
    const update = fake({ npmVersion: CURRENT, service: 'active' });
    assert.equal(
      await updateCommand(
        'seller',
        [],
        {
          env: released(home, { GYBLOS_INSTALLED_BY: 'npm' }),
          cwd: home,
          ...output,
        },
        update.system,
      ),
      1,
    );
    assert.deepEqual(
      update.runs.map((run) => run.command),
      ['npm'],
    );
  });
});

void test('update only explains the steps where it cannot replace itself: a checkout, the image and Windows npm', async () => {
  for (const [env, platform, expected] of [
    [{ GYBLOS_VERSION: '' }, 'linux', /checkout/],
    [
      { GYBLOS_CONTAINER: '1' },
      'linux',
      /On the host.*`sh install\.sh --network mainnet update`/s,
    ],
    [
      { GYBLOS_INSTALLED_BY: 'npm' },
      'win32',
      /gyblos seller service uninstall.*npm install -g gyblos@latest.*gyblos seller service install/s,
    ],
  ] as const)
    await withHome(
      async (home, output) => {
        const update = fake({ platform });
        const code = await updateCommand(
          'seller',
          [],
          { env: released(home, env), cwd: home, ...output },
          update.system,
        );
        assert.equal(code, 1);
        assert.match(output.err.join(''), expected);
        assert.deepEqual(update.runs, []);
      },
      { mainnet: true },
    );
});

void test('update says it is current when no newer release exists, and refuses arguments', async () => {
  await withHome(async (home, output) => {
    const update = fake({ latest: CURRENT });
    assert.equal(
      await updateCommand(
        'seller',
        [],
        { env: released(home), cwd: home, ...output },
        update.system,
      ),
      0,
    );
    assert.match(output.out.join(''), /up to date/);
    assert.deepEqual(update.runs, []);
  });
  await withHome(async (home, output) => {
    const update = fake();
    assert.equal(
      await updateCommand(
        'buyer',
        ['--now'],
        { env: released(home), cwd: home, ...output },
        update.system,
      ),
      1,
    );
    assert.match(output.err.join(''), /Usage: gyblos buyer update/);
    assert.deepEqual(update.fetched, []);
  });
});
