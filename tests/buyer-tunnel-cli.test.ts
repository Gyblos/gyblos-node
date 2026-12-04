import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

void test('tunnel status on a fresh home reports stopped without acquiring a connector', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-status-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', entry, 'buyer', 'tunnel', 'status', '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, GYBLOS_HOME: home },
      timeout: 10000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { running: false });
  assert.deepEqual(await readdir(home), []);
});

void test('tunnel stop refuses to report stopped while the supervisor holds a lock without a snapshot', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-lock-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { buyerTunnelLayout } = await import('@gyblos/config/home-gateway');
  const { ensurePrivateDirectory, acquireProcessLock } =
    await import('@gyblos/runtime/private-file');
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivateDirectory(layout.root);
  const lock = await acquireProcessLock(layout.lock);
  try {
    const entry = fileURLToPath(
      new URL('../apps/node/src/bin.ts', import.meta.url),
    );
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', entry, 'buyer', 'tunnel', 'stop'],
      {
        env: { ...process.env, GYBLOS_HOME: home },
        encoding: 'utf8',
        timeout: 10000,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /TUNNEL_STATE_UNAVAILABLE/);
  } finally {
    await lock.release();
  }
});

void test('an unrecognized flag is an options error', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-options-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', entry, 'buyer', 'tunnel', 'start', '--unknown'],
    { env: { ...process.env, GYBLOS_HOME: home }, encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TUNNEL_OPTIONS_INVALID/);
});

void test('a fresh but frozen snapshot naming a live unrelated PID cannot prove the connector is running', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-stale-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { buyerTunnelLayout } = await import('@gyblos/config/home-gateway');
  const { ensurePrivateDirectory, writePrivateFile } =
    await import('@gyblos/runtime/private-file');
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivateDirectory(layout.root);
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      instance: '01234567-1234-1234-1234-0123456789ab',
      pid: process.pid,
      updatedAt: Date.now(),
      startedAt: Date.now(),
      publicUrl: 'https://gateway.example.invalid',
      port: 4100,
      upstreamPort: 4101,
      ready: true,
      draining: false,
    }),
    4096,
  );
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', entry, 'buyer', 'tunnel', 'status', '--json'],
    {
      env: { ...process.env, GYBLOS_HOME: home },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TUNNEL_STATE_UNAVAILABLE/);
});

void test('a dead supervisor snapshot cannot mask a newly acquired tunnel lock', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-restart-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { buyerTunnelLayout } = await import('@gyblos/config/home-gateway');
  const { acquireProcessLock, ensurePrivateDirectory, writePrivateFile } =
    await import('@gyblos/runtime/private-file');
  const { stopTunnel } = await import('@gyblos/buyer/gateway-tunnel-state');
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivateDirectory(layout.root);
  const dead = spawnSync(process.execPath, ['-e', '']);
  assert.equal(dead.status, 0);
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      instance: '01234567-1234-1234-1234-0123456789ab',
      pid: dead.pid,
      updatedAt: Date.now(),
      startedAt: Date.now(),
      publicUrl: 'https://gateway.example.invalid',
      port: 4100,
      upstreamPort: 4101,
      ready: true,
      draining: false,
    }),
    4096,
  );
  const lock = await acquireProcessLock(layout.lock);
  try {
    await assert.rejects(stopTunnel(layout), /TUNNEL_STATE_UNAVAILABLE/);
  } finally {
    await lock.release();
  }
});

void test('a failed private snapshot read is retried before reporting a healthy supervisor', async (t) => {
  const { mkdir, rmdir } = await import('node:fs/promises');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { buyerTunnelLayout } = await import('@gyblos/config/home-gateway');
  const { ensurePrivatePaymentPaths, writePrivateFile } =
    await import('@gyblos/runtime/private-file');
  const { readTunnelState } =
    await import('@gyblos/buyer/gateway-tunnel-state');
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-read-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivatePaymentPaths({
    directory: layout.root,
    lock: layout.lock,
  });
  await mkdir(layout.state);
  const result = readTunnelState(layout).then(
    (value) => value,
    () => undefined,
  );
  await delay(100);
  await rmdir(layout.state);
  const startedAt = Date.now();
  const publish = () =>
    writePrivateFile(
      layout.state,
      JSON.stringify({
        instance: '01234567-1234-1234-1234-0123456789ab',
        pid: process.pid,
        updatedAt: Date.now(),
        startedAt,
        publicUrl: 'https://gateway.example.invalid',
        port: 4100,
        upstreamPort: 4101,
        ready: true,
        draining: false,
      }),
      4096,
    );
  await publish();
  await delay(600);
  await publish();
  assert.equal((await result)?.ready, true);
});

void test('a closed output pipe does not terminate the tunnel CLI', async () => {
  const { spawn } = await import('node:child_process');
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', entry, 'buyer', 'tunnel', '--help'],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  child.stdout.destroy();
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  assert.equal(status, 0);
});

void test('gateway status retains gateway activity when managed tunnel exposure is indeterminate', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-gateway-unknown-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { buyerTunnelLayout } = await import('@gyblos/config/home-gateway');
  const { ensurePrivatePaymentPaths, writePrivateFile } =
    await import('@gyblos/runtime/private-file');
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivatePaymentPaths({
    directory: layout.root,
    lock: layout.lock,
  });
  await writePrivateFile(layout.state, '{}', 4096);
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', entry, 'buyer', 'gateway', 'status', '--json'],
    { encoding: 'utf8', env: { ...process.env, GYBLOS_HOME: home } },
  );
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.running, false);
  assert.equal(report.exposure.mode, 'unknown');
  assert.equal(report.exposure.reachableFromInternet, null);
});

void test(
  'a delayed pipe reader receives the full status and error output',
  { skip: process.platform === 'win32', timeout: 20000 },
  async (t) => {
    const { spawn, execFileSync } = await import('node:child_process');
    const { constants } = await import('node:fs');
    const { open } = await import('node:fs/promises');
    const { once } = await import('node:events');

    const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-pipe-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const entry = fileURLToPath(
      new URL('./support/buyer-tunnel-worker.ts', import.meta.url),
    );
    for (const error of [false, true]) {
      const path = join(home, error ? 'stderr' : 'stdout');
      execFileSync('mkfifo', [path]);
      const reader = await open(
        path,
        constants.O_RDONLY | constants.O_NONBLOCK,
      );
      const writer = await open(
        path,
        constants.O_WRONLY | constants.O_NONBLOCK,
      );
      try {
        const buffer = Buffer.alloc(4096, 32);
        let filled = 0;
        for (const size of [buffer.length, 1]) {
          try {
            for (;;)
              filled += (await writer.write(buffer, 0, size)).bytesWritten;
          } catch (cause) {
            assert.ok(
              cause instanceof Error &&
                'code' in cause &&
                cause.code === 'EAGAIN',
            );
          }
        }
        const child = spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            entry,
            'reply',
            ...(error ? ['--unknown'] : ['status', '--json']),
          ],
          {
            env: { ...process.env, GYBLOS_HOME: home },
            stdio: [
              'ignore',
              error ? 'ignore' : writer.fd,
              error ? writer.fd : 'ignore',
              'ipc',
            ],
          },
        );
        const exited = once(child, 'exit');
        assert.deepEqual(await once(child, 'message'), [
          'attempted',
          undefined,
        ]);
        while (filled)
          filled -= (
            await reader.read(buffer, 0, Math.min(filled, buffer.length))
          ).bytesRead;
        assert.equal((await exited)[0], error ? 1 : 0);
        await writer.close();
        assert.equal(
          (await reader.readFile('utf8')).trim(),
          error ? 'TUNNEL_OPTIONS_INVALID' : '{"running":false}',
        );
      } finally {
        await writer.close();
        await reader.close();
      }
    }
  },
);
