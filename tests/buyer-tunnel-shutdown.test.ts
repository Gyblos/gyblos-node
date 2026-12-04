import assert from 'node:assert/strict';
import test from 'node:test';

import { GATEWAY_REQUEST_BACKSTOP_MS } from '@gyblos/buyer/gateway-constants';
import { TUNNEL } from '@gyblos/buyer/gateway-tunnel-constants';
import { launchConnector } from '@gyblos/node-app/buyer-tunnel-worker';

import { gatewayLatch } from './support/buyer-gateway-upstream';

void test('terminal interrupts reach the gateway supervisor before reaching its connector group', () => {
  let detached = false;
  let stdio: unknown;
  assert.throws(
    () =>
      launchConnector(
        'synthetic-token',
        {},
        () => {},
        process.platform === 'win32' ? undefined : 0,
        (_program, _args, options) => {
          detached = options?.detached === true;
          stdio = options?.stdio;
          throw new Error('synthetic spawn');
        },
      ),
    /synthetic spawn/,
  );
  assert.equal(detached, true);
  assert.deepEqual(
    stdio,
    process.platform === 'win32'
      ? ['ignore', 'ignore', 'ignore', 'ipc']
      : ['ignore', 'ignore', 'ignore', 'ipc', 0],
  );
});

void test('the stop wait allows the gateway request backstop plus connector cleanup', () => {
  assert.ok(TUNNEL.stopMs > GATEWAY_REQUEST_BACKSTOP_MS);
});

void test('an acquisition failure reaches the supervisor as a bounded code without upstream error text', async () => {
  const { fork } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const entry = fileURLToPath(
    new URL('./support/buyer-tunnel-worker.ts', import.meta.url),
  );
  const child = fork(entry, ['bad-download'], {
    env: { ...process.env, GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const messages: unknown[] = [];
  child.on('message', (message: unknown) => {
    messages.push(message);
  });
  await new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve());
    child.once('error', reject);
  });
  assert.deepEqual(messages, [{ code: 'TUNNEL_ACQUISITION_FAILED' }]);
});

void test(
  'the supervisor removes an orphaned connector after abrupt guardian loss',
  { skip: process.platform === 'win32', timeout: 15000 },
  async (t) => {
    const { fork } = await import('node:child_process');
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const home = await mkdtemp(join(tmpdir(), 'gyblos-group-cleanup-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const ready = gatewayLatch<void>();
    let guardian: ReturnType<typeof fork> | undefined;
    const launch = launchConnector(
      'synthetic-connector-secret',
      { ...process.env, GYBLOS_HOME: home },
      (online) => {
        if (online) ready.resolve();
      },
      process.platform === 'win32' ? undefined : 0,
      (_file, _args, options) => {
        guardian = fork(
          fileURLToPath(
            new URL('./support/buyer-tunnel-worker.ts', import.meta.url),
          ),
          ['worker', home],
          options,
        );
        return guardian;
      },
    );
    await Promise.race([
      ready.promise,
      launch.exited.then(() => {
        throw new Error('guardian exited before readiness');
      }),
    ]);
    const pid = Number(await readFile(join(home, 'connector-pid'), 'utf8'));
    try {
      guardian?.kill('SIGKILL');
      await launch.exited;
      await launch.stop();
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    } finally {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  },
);

void test(
  'POSIX connector launch requires a reserved listener before starting the guardian',
  { skip: process.platform === 'win32' },
  () => {
    assert.throws(
      () =>
        launchConnector(
          'synthetic-token',
          {},
          () => {},
          undefined,
          () => {
            throw new Error('unexpected guardian launch');
          },
        ),
      /TUNNEL_NOT_READY/,
    );
  },
);
