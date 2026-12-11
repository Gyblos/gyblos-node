// `gyblos seller service restart`: each platform restarts its installed service in place, waiting for the
// stopped service to be gone within its own bound (Task Scheduler's wait, launchd's ExitTimeOut) and saying
// how to start it again when that cannot be confirmed.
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
import {
  stopWindowsForRemoval,
  stopWindowsSupervisor,
  waitForAgentUnload,
  waitForTaskStop,
  windowsSupervisorStopped,
  windowsTaskStateValue,
  type WindowsTaskState,
} from '@gyblos/node-app/service-restart';
import { taskName, taskScriptHome } from '@gyblos/node-app/service-windows';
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
    assert.deepEqual(commands, [
      ['systemctl', '--user', 'restart', 'gyblos-seller.service'],
    ]);
    assert.equal(await readFile(path, 'utf8'), before);
    await writeFile(path, before.replace(/ seller start$/m, ' start'));
    commands.length = 0;
    const outdated = await service(run, ['restart'], system);
    assert.equal(outdated.code, 1);
    assert.match(outdated.output, new RegExp(SERVICE_ERRORS.OUTDATED));
    assert.match(outdated.output, /seller service uninstall/);
    assert.deepEqual(commands, []);
    await writeFile(
      path,
      before.replace(/ \S+ seller start$/m, ' apps/node/src/main.ts'),
    );
    const shim = await service(run, ['restart'], system);
    assert.equal(shim.code, 0, shim.output);
  }));

void test('each platform restarts its service in place: launchd bootout then bootstrap, Windows graceful stop then run', () => {
  const plist = '/Users/synthetic/Library/LaunchAgents/com.gyblos.seller.plist';
  assert.deepEqual(
    serviceLocation(SERVICE_KINDS.LAUNCHD, '/Users/synthetic', 501).restart,
    [
      ['launchctl', 'bootout', 'gui/501', plist],
      ['launchctl', 'bootstrap', 'gui/501', plist],
    ],
  );
  const task = serviceLocation(
    SERVICE_KINDS.SCHEDULED_TASK,
    'C:\\Users\\synthetic',
    0,
  ).restart;
  assert.equal(task.length, 1);
  assert.deepEqual(task[0]!.slice(0, 3), ['schtasks.exe', '/Run', '/TN']);
});

void test('Windows waits for the stopped task to end before running it again, within a bound', async () => {
  const states = [
    SERVICE.taskStates.running,
    SERVICE.taskStates.queued,
    SERVICE.taskStates.ready,
  ];
  const asked: string[] = [];
  const system = {
    windowsTaskState: async (task: string) => {
      asked.push(task);
      return states.shift() ?? SERVICE.taskStates.ready;
    },
  };
  await waitForTaskStop(system, 'Gyblos\\Seller-abc', {
    waitMs: 1000,
    pollMs: 1,
  });
  assert.equal(asked.length, 3);
  await assert.rejects(
    waitForTaskStop(
      { windowsTaskState: async () => SERVICE.taskStates.running },
      'Gyblos\\Seller-abc',
      { waitMs: 5, pollMs: 1 },
    ),
    (error) =>
      error instanceof ServiceError &&
      error.code === SERVICE_ERRORS.COMMAND_FAILED,
  );
});

// Simulated time: each poll advances the clock by its sleep, so long deadlines run instantly.
function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

void test('macOS waits for launchd to unload within its stop window, longer than the Windows task wait', async () => {
  // launchd still lists the agent at 30 s and removes it at 40 s, inside ExitTimeOut.
  const clock = fakeClock();
  const unloadAtMs = 40_000;
  await waitForAgentUnload(
    { launchAgentLoaded: async () => clock.now() < unloadAtMs },
    'gui/501/com.gyblos.seller',
    clock,
  );
  assert.ok(clock.now() >= unloadAtMs);
  assert.ok(unloadAtMs > SERVICE.taskStopWaitMs);
  const windows = fakeClock();
  await assert.rejects(
    waitForTaskStop(
      {
        windowsTaskState: async () =>
          windows.now() < unloadAtMs
            ? SERVICE.taskStates.running
            : SERVICE.taskStates.ready,
      },
      'Gyblos\\Seller-abc',
      undefined,
      windows,
    ),
    (error) =>
      error instanceof ServiceError &&
      error.code === SERVICE_ERRORS.COMMAND_FAILED,
  );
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

void test('a Windows restart falls back to a running pre-lock task without trusting a stopped or queued one', async () => {
  const attempts: boolean[] = [];
  let state: WindowsTaskState = SERVICE.taskStates.running;
  const system = {
    accountHome: 'C:\\Users\\seller',
    stopWindowsService: async (
      _home: string,
      options?: { trustMissingLockPipe?: boolean },
    ) => {
      const trust = options?.trustMissingLockPipe === true;
      attempts.push(trust);
      return trust;
    },
    windowsTaskState: async (task: string) => {
      assert.equal(task, taskName(system.accountHome));
      return state;
    },
  };
  assert.equal(await stopWindowsSupervisor(system, 'D:\\Seller'), true);
  assert.deepEqual(attempts, [false, true]);

  attempts.length = 0;
  state = SERVICE.taskStates.ready;
  assert.equal(await stopWindowsSupervisor(system, 'D:\\Seller'), false);
  assert.deepEqual(attempts, [false]);

  state = SERVICE.taskStates.queued;
  assert.equal(await stopWindowsSupervisor(system, 'D:\\Seller'), false);
  assert.deepEqual(attempts, [false, false]);
});

void test('Windows task evidence treats unknown state as unjudgeable', () => {
  assert.equal(
    windowsTaskStateValue(SERVICE.taskStates.running),
    SERVICE.taskStates.running,
  );
  assert.equal(
    windowsTaskStateValue(SERVICE.taskStates.queued),
    SERVICE.taskStates.queued,
  );
  assert.equal(
    windowsTaskStateValue(SERVICE.taskStates.ready),
    SERVICE.taskStates.ready,
  );
  assert.equal(
    windowsTaskStateValue(SERVICE.taskStates.disabled),
    SERVICE.taskStates.disabled,
  );
  assert.throws(() => windowsTaskStateValue('Unknown'), {
    code: SERVICE_ERRORS.COMMAND_FAILED,
  });
});

void test('Windows removal evidence fails closed while a task may still run', async () => {
  let stop = true;
  let state: WindowsTaskState | Error = SERVICE.taskStates.running;
  const system = {
    accountHome: 'C:\\Users\\seller',
    stopWindowsService: async () => stop,
    windowsTaskState: async () => {
      if (state instanceof Error) throw state;
      return state;
    },
  };
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), true);

  stop = false;
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), false);
  let remediation = '';
  await assert.rejects(
    stopWindowsForRemoval(system, 'D:\\Seller', {
      stderr: (text) => {
        remediation += text;
      },
    }),
    (error) =>
      error instanceof ServiceError &&
      error.code === SERVICE_ERRORS.UNINSTALL_INCOMPLETE,
  );
  assert.equal(
    remediation,
    `schtasks /End /TN "${taskName(system.accountHome)}"\n`,
  );
  state = SERVICE.taskStates.queued;
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), false);
  system.stopWindowsService = async () => {
    throw new Error('stop unavailable');
  };
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), false);
  system.stopWindowsService = async () => stop;
  state = new Error('state unavailable');
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), false);
  state = SERVICE.taskStates.ready;
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), true);
  state = SERVICE.taskStates.disabled;
  assert.equal(await windowsSupervisorStopped(system, 'D:\\Seller'), true);
});

void test('Windows reads the seller home the installed task runs, not the invoking shell', () => {
  const script = [
    '@echo off',
    'rem Gyblos seller service, started by the scheduled task Gyblos\\Seller-abc.',
    '"C:\\Program Files\\Gyblos\\gyblos.exe" service-run --home "D:\\Seller" --config "D:\\Seller\\config.toml"',
    '',
  ].join('\r\n');
  assert.equal(taskScriptHome(script), 'D:\\Seller');
  assert.equal(taskScriptHome('@echo off\r\n'), undefined);
  assert.equal(
    taskScriptHome('x --home "relative\\path" --config "C:\\c.toml"'),
    undefined,
  );
});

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
