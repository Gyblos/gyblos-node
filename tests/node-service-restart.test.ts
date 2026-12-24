import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  SERVICE,
  SERVICE_ERRORS,
  SERVICE_KINDS,
} from '@gyblos/node-app/constants';
import { ServiceError, serviceLocation } from '@gyblos/node-app/service';
import { waitForAgentUnload } from '@gyblos/node-app/service-restart';
import {
  legacyService,
  requireCurrentService,
} from '@gyblos/node-app/status-system';

import { scenario } from './support/doctor-fixture';
import { fakeSystem, readySeller, service } from './support/service-cli';

void test('restart keeps the installed unit and its limits; without a service it says so', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run);
    const missing = await service(run, ['restart'], system);
    assert.equal(missing.code, 1);
    assert.match(missing.output, /Not installed/);
    assert.equal(
      (await service(run, ['install', '--memory', '3G'], system)).code,
      0,
    );
    const path = join(
      run.root,
      'account/.config/systemd/user/gyblos-seller.service',
    );
    const before = await readFile(path, 'utf8');
    commands.length = 0;
    const restarted = await service(run, ['restart'], system);
    assert.equal(restarted.code, 0, restarted.output);
    const recovery = [
      ['systemctl', '--user', 'reset-failed', 'gyblos-seller.service'],
      ['systemctl', '--user', 'restart', 'gyblos-seller.service'],
    ];
    assert.deepEqual(commands, recovery);
    commands.length = 0;
    const unloaded = await service(run, ['restart'], {
      ...system,
      run: async (argv) => {
        commands.push([...argv]);
        return argv.includes('reset-failed') ? 1 : 0;
      },
    });
    assert.equal(unloaded.code, 0, unloaded.output);
    assert.deepEqual(commands, recovery);
    assert.equal(await readFile(path, 'utf8'), before);
    await writeFile(path, before.replace(/ seller start$/m, ' start'));
    commands.length = 0;
    const outdated = await service(run, ['restart'], system);
    assert.equal(outdated.code, 1);
    assert.match(outdated.output, new RegExp(SERVICE_ERRORS.OUTDATED));
    assert.match(outdated.output, /top-level gyblos start command/);
    assert.equal(outdated.output.includes('pnpm gyblos start'), false);
    assert.match(outdated.output, /seller service uninstall/);
    assert.deepEqual(commands, []);
    await writeFile(
      path,
      before.replace(/ \S+ seller start$/m, ' apps/node/src/main.ts'),
    );
    commands.length = 0;
    const legacy = await service(run, ['restart'], system);
    assert.equal(legacy.code, 1, legacy.output);
    assert.match(legacy.output, new RegExp(SERVICE_ERRORS.OUTDATED));
    assert.match(legacy.output, /apps\/node\/src\/main\.ts/);
    assert.match(legacy.output, /seller service uninstall/);
    assert.deepEqual(commands, []);
  }));

void test('restart refuses a legacy launch agent before touching it', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run, 'darwin');
    const agents = join(system.accountHome, 'Library/LaunchAgents');
    await mkdir(agents, { recursive: true });
    await writeFile(
      join(agents, 'com.gyblos.seller.plist'),
      '<string>apps/node/src/main.ts</string>\n',
    );
    const legacy = await service(run, ['restart'], system);
    assert.equal(legacy.code, 1, legacy.output);
    assert.match(legacy.output, new RegExp(SERVICE_ERRORS.OUTDATED));
    assert.match(legacy.output, /apps\/node\/src\/main\.ts/);
    assert.match(legacy.output, /seller service uninstall/);
    assert.deepEqual(commands, []);
  }));

void test('launchd restarts the agent in place: bootout, then bootstrap', () => {
  const plist = '/Users/synthetic/Library/LaunchAgents/com.gyblos.seller.plist';
  assert.deepEqual(
    serviceLocation(SERVICE_KINDS.LAUNCHD, '/Users/synthetic', 501).restart,
    [
      ['launchctl', 'bootout', 'gui/501', plist],
      ['launchctl', 'bootstrap', 'gui/501', plist],
    ],
  );
});

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

void test('macOS waits for launchd to unload within its stop window', async () => {
  // launchd still lists the agent at 30 s and removes it at 40 s, inside ExitTimeOut.
  const clock = fakeClock();
  const unloadAtMs = 40_000;
  await waitForAgentUnload(
    { launchAgentLoaded: async () => clock.now() < unloadAtMs },
    'gui/501/com.gyblos.seller',
    clock,
  );
  assert.ok(clock.now() >= unloadAtMs);
  // Past the agent's own stop timeout plus margin, restart gives up instead of waiting forever.
  const stuck = fakeClock();
  await assert.rejects(
    waitForAgentUnload(
      { launchAgentLoaded: async () => true },
      'gui/501/com.gyblos.seller',
      stuck,
    ),
    (error) =>
      error instanceof ServiceError &&
      error.code === SERVICE_ERRORS.COMMAND_FAILED,
  );
  assert.equal(
    stuck.now(),
    (SERVICE.stopTimeoutSeconds + SERVICE.agentStopMarginSeconds) *
      SERVICE.secondMs,
  );
});

void test('macOS restart stops the agent gracefully with bootout, waits until it is gone, then bootstraps it', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system, commands } = fakeSystem(run, 'darwin');
    const plist = join(
      run.root,
      'account/Library/LaunchAgents/com.gyblos.seller.plist',
    );
    await mkdir(join(run.root, 'account/Library/LaunchAgents'), {
      recursive: true,
    });
    await writeFile(plist, '<plist/>');
    system.run = async (argv) => {
      commands.push([...argv]);
      return argv[1] === 'bootout' ? 1 : 0;
    };
    const loaded = [true, true, false];
    system.launchAgentLoaded = async (target) => {
      commands.push(['loaded?', target]);
      return loaded.shift() ?? false;
    };
    const restarted = await service(run, ['restart'], system);
    assert.equal(restarted.code, 0, restarted.output);
    const target = `gui/${system.uid}/com.gyblos.seller`;
    assert.deepEqual(commands, [
      ['launchctl', 'bootout', `gui/${system.uid}`, plist],
      ['loaded?', target],
      ['loaded?', target],
      ['loaded?', target],
      ['launchctl', 'bootstrap', `gui/${system.uid}`, plist],
    ]);
    assert.equal(
      commands.some((command) => command.includes('kickstart')),
      false,
    );
  }));

void test('a macOS restart that cannot reload the agent prints a pasteable bootstrap command', () =>
  scenario({ free: true }, async (run) => {
    await readySeller(run);
    const { system } = fakeSystem(run, 'darwin');
    system.accountHome = join(run.root, 'my account home');
    const agents = join(system.accountHome, 'Library/LaunchAgents');
    await mkdir(agents, { recursive: true });
    const plist = join(agents, 'com.gyblos.seller.plist');
    await writeFile(plist, '<plist/>');
    system.run = async (argv) => (argv[1] === 'bootstrap' ? 1 : 0);
    const restarted = await service(run, ['restart'], system);
    assert.notEqual(restarted.code, 0);
    assert.ok(
      restarted.output.includes(
        `launchctl bootstrap gui/${system.uid} '${plist}'`,
      ),
      restarted.output,
    );
  }));

void test('restart reads the definition only for a systemd unit or a launch agent, and refuses one it cannot read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-restart-task-'));
  try {
    const unreadable = join(root, 'task');
    await mkdir(unreadable);
    const bareStart = join(root, 'bare-start');
    await writeFile(bareStart, 'ExecStart=/x start\n');
    const account = { accountHome: root, uid: undefined };
    await requireCurrentService({ ...account, platform: 'win32' }, unreadable);
    await requireCurrentService({ ...account, platform: 'win32' }, bareStart);
    await assert.rejects(
      requireCurrentService(
        { accountHome: root, uid: 501, platform: 'linux' },
        unreadable,
      ),
      (error: unknown) =>
        error instanceof ServiceError && error.code === SERVICE_ERRORS.OUTDATED,
    );
    await assert.rejects(
      requireCurrentService(
        { ...account, platform: 'win32' },
        join(root, 'missing'),
      ),
      (error: unknown) =>
        error instanceof ServiceError &&
        error.code === SERVICE_ERRORS.NOT_INSTALLED,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('status flags only a definition that exists, never a service it cannot locate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-status-legacy-'));
  try {
    const linux = (accountHome: string) => ({
      platform: 'linux' as const,
      uid: 1000,
      accountHome,
    });
    assert.equal(await legacyService(linux(join(root, "o'brien"))), false);
    assert.equal(await legacyService(linux('relative/home')), false);
    await writeFile(join(root, '.config'), '');
    assert.equal(await legacyService(linux(root)), false);
    await rm(join(root, '.config'));
    await mkdir(join(root, SERVICE.systemdUserDirectory, SERVICE.unit), {
      recursive: true,
    });
    assert.equal(await legacyService(linux(root)), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
