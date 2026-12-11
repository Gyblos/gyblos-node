import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SERVICE, SERVICE_ERRORS } from '@gyblos/node-app/constants';
import { ServiceError } from '@gyblos/node-app/service';
import {
  stopWindowsForRemoval,
  stopWindowsSupervisor,
  windowsSupervisorStopped,
  windowsTaskState,
  windowsTaskStateValue,
  type WindowsTaskState,
} from '@gyblos/node-app/service-restart';
import { taskName } from '@gyblos/node-app/service-windows';

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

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
  assert.equal(
    await stopWindowsSupervisor(system, 'D:\\Seller'),
    SERVICE.stopOutcomes.legacySignaled,
  );
  assert.deepEqual(attempts, [false, true]);

  attempts.length = 0;
  state = SERVICE.taskStates.ready;
  assert.equal(
    await stopWindowsSupervisor(system, 'D:\\Seller'),
    SERVICE.stopOutcomes.none,
  );
  assert.deepEqual(attempts, [false]);

  state = SERVICE.taskStates.queued;
  assert.equal(
    await stopWindowsSupervisor(system, 'D:\\Seller'),
    SERVICE.stopOutcomes.none,
  );
  assert.deepEqual(attempts, [false, false]);
});

void test('a Windows control-stop failure is unconfirmed evidence, never an escaping exception', async () => {
  const failing = {
    accountHome: 'C:\\Users\\seller',
    stopWindowsService: async () => {
      throw new Error('the seller did not stop in time');
    },
    windowsTaskState: async () => SERVICE.taskStates.running,
  };
  assert.equal(
    await stopWindowsSupervisor(failing, 'D:\\Seller'),
    SERVICE.stopOutcomes.none,
  );
  const migrationFails = {
    accountHome: 'C:\\Users\\seller',
    stopWindowsService: async (
      _home: string,
      options?: { trustMissingLockPipe?: boolean },
    ) => {
      if (options?.trustMissingLockPipe === true)
        throw new Error('closed without confirming');
      return false;
    },
    windowsTaskState: async () => SERVICE.taskStates.running,
  };
  assert.equal(
    await stopWindowsSupervisor(migrationFails, 'D:\\Seller'),
    SERVICE.stopOutcomes.none,
  );
});

void test(
  'a hung Windows task-state probe is cut off within its own bound',
  { skip: process.platform === 'win32' },
  async () => {
    const bin = await mkdtemp(join(tmpdir(), 'gyblos-powershell-'));
    const path = process.env.PATH;
    try {
      const fake = join(bin, 'powershell.exe');
      await writeFile(fake, '#!/bin/sh\nsleep 10\n');
      await chmod(fake, 0o755);
      process.env.PATH = `${bin}:${path ?? ''}`;
      const started = performance.now();
      await assert.rejects(
        windowsTaskState('Gyblos\\Seller-abc', 200),
        (error: unknown) =>
          typeof error === 'object' &&
          error !== null &&
          'killed' in error &&
          error.killed === true,
      );
      assert.ok(performance.now() - started < 5_000);
    } finally {
      process.env.PATH = path;
      await rm(bin, { recursive: true, force: true });
    }
  },
);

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

void test('Windows removal does not trust a legacy pipe close without task evidence', async () => {
  let state: WindowsTaskState = SERVICE.taskStates.running;
  const system = {
    accountHome: 'C:\\Users\\seller',
    stopWindowsService: async (
      _home: string,
      options?: { trustMissingLockPipe?: boolean },
    ) => options?.trustMissingLockPipe === true,
    windowsTaskState: async () => state,
  };
  const stuck = fakeClock();
  assert.equal(
    await windowsSupervisorStopped(system, 'D:\\Seller', stuck),
    false,
  );
  state = SERVICE.taskStates.ready;
  assert.equal(
    await windowsSupervisorStopped(system, 'D:\\Seller', fakeClock()),
    true,
  );
});

void test('Windows removal waits for the task after a confirmed supervisor stop', async () => {
  let state: WindowsTaskState = SERVICE.taskStates.running;
  const system = {
    accountHome: 'C:\\Users\\seller',
    stopWindowsService: async () => true,
    windowsTaskState: async () => state,
  };
  assert.equal(
    await windowsSupervisorStopped(system, 'D:\\Seller', fakeClock()),
    false,
  );
  state = SERVICE.taskStates.ready;
  assert.equal(
    await windowsSupervisorStopped(system, 'D:\\Seller', fakeClock()),
    true,
  );
});

void test('Windows removal evidence fails closed while a task may still run', async () => {
  let stop = true;
  let state: WindowsTaskState | Error = SERVICE.taskStates.ready;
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
  state = SERVICE.taskStates.running;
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
