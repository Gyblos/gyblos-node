import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import { hostname, tmpdir } from 'node:os';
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
import { STOP_MESSAGE } from '@gyblos/runtime';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

async function withRoot(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-service-pipe-'));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await run(root);
  } finally {
    process.chdir(cwd);
    await rm(root, { recursive: true, force: true });
  }
}

async function fixture(root: string) {
  const home = join(root, 'home');
  await mkdir(home, { mode: 0o700 });
  await writeFile(join(home, 'seller.env'), '', { mode: 0o600 });
  const config = join(home, 'config.toml');
  await writeFile(config, '');
  const program = join(root, 'seller.mjs');
  const record = join(root, 'seller.txt');
  await writeFile(
    program,
    `import { appendFileSync } from 'node:fs';\nconst work = setInterval(() => {}, 1000);\nappendFileSync(${JSON.stringify(record)}, 'started\\n');\nprocess.on('message', (message) => {\n  if (message === ${JSON.stringify(STOP_MESSAGE)}) {\n    clearInterval(work);\n    process.exit(0);\n  }\n});\n`,
  );
  return {
    args: ['--home', home, '--config', config],
    home,
    program,
    record,
  };
}

async function waitForStarts(path: string, count: number) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const text = await readFile(path, 'utf8').catch(() => '');
    if (text.split('\n').filter(Boolean).length >= count) return text;
    await delay(25);
  }
  throw new Error(`${path} never recorded ${count} starts`);
}

function listen(server: Server, path: string) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => resolve());
  });
}

function close(server: Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

const pipeFile = (home: string) => join(home, HOME_FILES.servicePipe);
const readPipeSecret = async (home: string) =>
  (await readFile(pipeFile(home), 'utf8')).trim();
const writePipe = (home: string, secret: string) =>
  writeFile(pipeFile(home), `${secret}\n`, { mode: 0o600 });
const newPipe = () =>
  pipeName(randomBytes(SERVICE.pipeSecretBytes).toString('hex'));
const missing = (path: string) => readFile(path, 'utf8').catch(() => undefined);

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
        delay(750).then(() => 'running'),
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
        assert.equal(await windowsServiceRunning(service.home), false);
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
        assert.equal(await windowsServiceRunning(service.home), false);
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
        delay(750).then(() => 'running'),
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
  'an oversized control request is closed without stopping the seller',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const running = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const pipe = await servicePipe(service.home);
      assert.ok(pipe);
      const socket = connect(pipe);
      socket.on('error', () => undefined);
      await once(socket, 'connect');
      const closing = once(socket, 'close').then(() => true);
      socket.write('x'.repeat(1024));
      const closed = await Promise.race([
        closing,
        delay(500).then(() => false),
      ]);
      try {
        assert.equal(closed, true);
      } finally {
        socket.destroy();
        assert.equal(await requestStop(pipe), true);
        assert.equal(await running, 0);
      }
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
        delay(750).then(() => 'running'),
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
