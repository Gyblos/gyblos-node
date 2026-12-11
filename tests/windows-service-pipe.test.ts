import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { HOME_FILES } from '@gyblos/config/home';
import { SERVICE } from '@gyblos/node-app/constants';
import {
  requestStop,
  servicePipe,
  serviceRun,
  stopWindowsService,
  windowsServiceRunning,
} from '@gyblos/node-app/service-run';
import { pipeName } from '@gyblos/node-app/service-windows';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

import {
  close,
  fixture,
  listen,
  missing,
  newPipe,
  pipeFile,
  readPipeSecret,
  waitForStarts,
  withRoot,
  writePipe,
} from './support/windows-service-pipe';

void test(
  'the supervisor creates a fresh pipe secret on first start and rotates it on restart',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const first = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const firstPipe = await servicePipe(service.home);
      assert.ok(firstPipe);
      assert.equal(await requestStop(firstPipe), true);
      assert.equal(await first, 0);

      await rm(service.record);
      const second = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const secondPipe = await servicePipe(service.home);
      assert.ok(secondPipe);
      assert.notEqual(secondPipe, firstPipe);
      const secret = await readPipeSecret(service.home);
      assert.equal(secondPipe, pipeName(secret));
      assert.equal(await requestStop(secondPipe), true);
      assert.equal(await second, 0);
      assert.equal(
        await readFile(pipeFile(service.home), 'utf8').catch(() => undefined),
        undefined,
      );
      const log = await readFile(join(service.home, 'service.log'), 'utf8');
      assert.equal(log.includes('could not release the service lock'), false);
    });
  },
);

void test(
  'a squatted copied pipe secret is replaced instead of reused',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const secret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
      await writePipe(service.home, secret);
      const squatted = createServer();
      await listen(squatted, pipeName(secret));
      try {
        const running = serviceRun(service.args, { program: service.program });
        await waitForStarts(service.record, 1);
        const current = await servicePipe(service.home);
        assert.ok(current);
        assert.notEqual(current, pipeName(secret));
        assert.equal(await requestStop(current), true);
        assert.equal(await running, 0);
        const log = await readFile(join(service.home, 'service.log'), 'utf8');
        assert.equal(log.includes('already running for this home'), false);
      } finally {
        await close(squatted);
      }
    });
  },
);

void test(
  'a second supervisor for the same home leaves the running owner alone',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const owner = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const ownerPipe = await servicePipe(service.home);
      assert.ok(ownerPipe);
      const alternate = `${ownerPipe}-second`;
      const duplicate = serviceRun(service.args, {
        program: service.program,
        pipe: alternate,
      });
      const outcome = await Promise.race([
        duplicate.then((code) => `exit:${code}`),
        delay(5_000).then(() => 'running'),
      ]);
      if (outcome === 'running') {
        assert.equal(await requestStop(alternate), true);
        await duplicate;
      }
      assert.equal(outcome, 'exit:0');
      const starts = (await readFile(service.record, 'utf8'))
        .split('\n')
        .filter(Boolean);
      assert.equal(starts.length, 1);
      assert.equal(await requestStop(ownerPipe), true);
      assert.equal(await owner, 0);
    });
  },
);

void test(
  'a claimed control pipe is a startup failure, not another supervisor',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const secret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
      const claimed = createServer();
      await listen(claimed, pipeName(secret));
      try {
        const code = await serviceRun(service.args, {
          program: service.program,
          pipe: pipeName(secret),
        });
        assert.equal(code, 1);
        assert.equal(await missing(service.record), undefined);
        const log = await readFile(join(service.home, 'service.log'), 'utf8');
        assert.ok(log.includes('could not claim the service pipe'));
        assert.equal(log.includes('already running for this home'), false);
      } finally {
        await close(claimed);
      }
    });
  },
);

void test(
  'a stopped supervisor leaves no pipe for a squatter to impersonate',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const running = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const pipe = await servicePipe(service.home);
      assert.ok(pipe);
      const secret = await readPipeSecret(service.home);
      assert.equal(await requestStop(pipe), true);
      assert.equal(await running, 0);
      const squatted = createServer();
      await listen(squatted, pipe);
      try {
        await writePipe(service.home, secret);
        assert.equal(
          await windowsServiceRunning(service.home, {
            taskState: async () => SERVICE.taskStates.ready,
          }),
          false,
        );
        assert.equal(await stopWindowsService(service.home), false);
      } finally {
        await close(squatted);
      }
    });
  },
);

void test(
  'a copied pipe publication is not trusted under a new supervisor generation',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const copiedSecret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
      const copied = createServer();
      await listen(copied, pipeName(copiedSecret));
      const running = serviceRun(service.args, { program: service.program });
      let pipe: string | undefined;
      try {
        await waitForStarts(service.record, 1);
        pipe = await servicePipe(service.home);
        assert.ok(pipe);
        await writePipe(service.home, copiedSecret);
        assert.equal(
          await windowsServiceRunning(service.home, {
            taskState: async () => SERVICE.taskStates.ready,
          }),
          false,
        );
        assert.equal(await stopWindowsService(service.home), false);
        assert.equal(await requestStop(pipe), true);
        assert.equal(await running, 0);
      } finally {
        if (pipe) await requestStop(pipe).catch(() => false);
        assert.equal(await running.catch(() => 1), 0);
        await close(copied);
      }
    });
  },
);

void test(
  'a pipe publication that cannot be retired keeps a fail-closed lock marker',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const running = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const pipe = await servicePipe(service.home);
      assert.ok(pipe);
      const secret = await readPipeSecret(service.home);
      await rm(pipeFile(service.home));
      await mkdir(pipeFile(service.home));
      assert.equal(await requestStop(pipe), true);
      assert.equal(await running, 0);
      await rm(pipeFile(service.home), { recursive: true });
      await writePipe(service.home, secret);
      const squatted = createServer((socket) => {
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          if (chunk.trim() === SERVICE.stopRequest) socket.end();
        });
      });
      await listen(squatted, pipe);
      try {
        assert.equal(
          await stopWindowsService(service.home, {
            trustMissingLockPipe: true,
          }),
          false,
        );
      } finally {
        await close(squatted);
      }
    });
  },
);

void test(
  'a pre-lock control pipe is trusted only when migration allows it',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const secret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
      const pipe = pipeName(secret);
      await writePipe(service.home, secret);
      const legacy = createServer((socket) => {
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          if (chunk.trim() === SERVICE.stopRequest) socket.end();
        });
      });
      await listen(legacy, pipe);
      try {
        assert.equal(await stopWindowsService(service.home), false);
        assert.equal(
          await stopWindowsService(service.home, {
            trustMissingLockPipe: true,
          }),
          true,
        );
        const lock = join(service.home, HOME_FILES.serviceLock);
        await writeFile(lock, 'not a process lock', { mode: 0o600 });
        assert.equal(
          await stopWindowsService(service.home, {
            trustMissingLockPipe: true,
          }),
          false,
        );
        await rm(lock);
        await writeFile(`${lock}${PROCESS_LOCK.guardSuffix}`, '', {
          mode: 0o600,
        });
        assert.equal(
          await stopWindowsService(service.home, {
            trustMissingLockPipe: true,
          }),
          false,
        );
      } finally {
        await close(legacy);
      }
    });
  },
);

void test(
  'a pre-lock service answers status only while its task reports running',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const secret = randomBytes(SERVICE.pipeSecretBytes).toString('hex');
      const pipe = pipeName(secret);
      await writePipe(service.home, secret);
      const legacy = createServer();
      await listen(legacy, pipe);
      try {
        assert.equal(
          await windowsServiceRunning(service.home, {
            taskState: async () => SERVICE.taskStates.running,
          }),
          true,
        );
        for (const taskState of [
          async () => SERVICE.taskStates.ready,
          async () => SERVICE.taskStates.queued,
          async () => {
            throw new Error('state unavailable');
          },
        ] as const)
          assert.equal(
            await windowsServiceRunning(service.home, { taskState }),
            false,
          );
        const lock = join(service.home, HOME_FILES.serviceLock);
        await writeFile(lock, 'not a process lock', { mode: 0o600 });
        assert.equal(
          await windowsServiceRunning(service.home, {
            taskState: async () => SERVICE.taskStates.running,
          }),
          false,
        );
        await rm(lock);
        await rm(pipeFile(service.home));
        let probed = false;
        assert.equal(
          await windowsServiceRunning(service.home, {
            taskState: async () => {
              probed = true;
              return SERVICE.taskStates.running;
            },
          }),
          false,
        );
        assert.equal(probed, false);
      } finally {
        await close(legacy);
      }
    });
  },
);

void test(
  'a foreign-host service lock fails startup instead of looking like a live supervisor',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const dead = spawnSync(process.execPath, ['-e', '']).pid;
      await writeFile(
        join(service.home, HOME_FILES.serviceLock),
        JSON.stringify({ pid: dead, host: 'another-host' }),
        { mode: 0o600 },
      );
      const pipe = newPipe();
      const attempt = serviceRun(service.args, {
        program: service.program,
        pipe,
      });
      const outcome = await Promise.race([
        attempt.then((code) => `exit:${code}`),
        delay(5_000).then(() => 'running'),
      ]);
      if (outcome === 'running') {
        assert.equal(await requestStop(pipe), true);
        await attempt;
      }
      assert.equal(outcome, 'exit:1');
      assert.equal(await missing(service.record), undefined);
      const log = await readFile(join(service.home, 'service.log'), 'utf8');
      assert.equal(log.includes('already running for this home'), false);
    });
  },
);

void test(
  'a lock state that cannot be judged fails closed instead of weakening ownership',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const dead = spawnSync(process.execPath, ['-e', '']).pid;
      const lock = join(service.home, HOME_FILES.serviceLock);
      await writeFile(lock, JSON.stringify({ pid: dead, host: hostname() }), {
        mode: 0o600,
      });
      await writeFile(`${lock}${PROCESS_LOCK.guardSuffix}`, '', {
        mode: 0o600,
      });
      const pipe = newPipe();
      const attempt = serviceRun(service.args, {
        program: service.program,
        pipe,
      });
      const outcome = await Promise.race([
        attempt.then((code) => `exit:${code}`),
        delay(5_000).then(() => 'running'),
      ]);
      if (outcome === 'running') {
        assert.equal(await requestStop(pipe), true);
        await attempt;
      }
      assert.equal(outcome, 'exit:1');
      assert.equal(await missing(service.record), undefined);
    });
  },
);
