import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { superviseTunnel } from '@gyblos/buyer/gateway-tunnel';
import { TUNNEL_CODES } from '@gyblos/buyer/gateway-tunnel-constants';
import {
  readTunnelState,
  stopTunnel,
} from '@gyblos/buyer/gateway-tunnel-state';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';

import { gatewayLatch, syntheticBuyer } from './support/buyer-gateway-upstream';

async function bindAndRelease(port: number) {
  const server = createServer();
  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

function killFixture(pid: number) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH'))
      throw error;
  }
}

void test(
  'a managed connector retains the gateway port across abrupt POSIX supervisor loss until it exits',
  { skip: process.platform === 'win32', timeout: 20000 },
  async (t) => {
    const home = await mkdtemp(
      join(await realpath(tmpdir()), 'gyblos-retention-'),
    );
    t.after(() => rm(home, { recursive: true, force: true }));
    const upstream = await syntheticBuyer();
    t.after(() => upstream.close());
    const port = await bindAndRelease(0);
    const supervisor = fork(
      fileURLToPath(
        new URL('./support/buyer-tunnel-retention.ts', import.meta.url),
      ),
      ['supervise', String(port), String(upstream.port)],
      {
        env: {
          ...process.env,
          GYBLOS_HOME: home,
          GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token',
        },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    t.after(() => {
      supervisor.kill('SIGKILL');
    });
    const exited = once(supervisor, 'exit');
    assert.equal(
      (await Promise.race([once(supervisor, 'message'), exited]))[0],
      'ready',
    );
    const record: unknown = JSON.parse(
      await readFile(join(home, 'fixture-child'), 'utf8'),
    );
    assert.ok(
      record &&
        typeof record === 'object' &&
        'pid' in record &&
        typeof record.pid === 'number' &&
        'guardian' in record &&
        typeof record.guardian === 'number' &&
        'metricsPort' in record &&
        typeof record.metricsPort === 'number',
    );
    const pid = record.pid;
    const guardian = record.guardian;
    process.kill(guardian, 'SIGSTOP');
    try {
      assert.ok(
        'socket' in record && record.socket === true,
        'connector has no inherited socket reservation',
      );
      supervisor.kill('SIGKILL');
      await exited;
      await assert.rejects(
        readTunnelState(buyerTunnelLayout({ GYBLOS_HOME: home })),
        /TUNNEL_STATE_UNAVAILABLE/,
      );
      await assert.rejects(bindAndRelease(port), { code: 'EADDRINUSE' });
      process.kill(guardian, 'SIGKILL');
      const metrics = `http://127.0.0.1:${record.metricsPort}/ready`;
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(metrics, {
          signal: AbortSignal.timeout(2000),
        });
        if (Number(await response.text()) !== guardian) break;
        assert.ok(
          attempt < 100,
          'synthetic connector still belongs to guardian',
        );
        await delay(25);
      }
      await assert.rejects(bindAndRelease(port), { code: 'EADDRINUSE' });
    } finally {
      killFixture(pid);
      killFixture(guardian);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        assert.equal(await bindAndRelease(port), port);
        break;
      } catch (error) {
        if (
          attempt === 100 ||
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EADDRINUSE'
          )
        )
          throw error;
        await delay(25);
      }
    }
  },
);

void test('unconfirmed connector cleanup leaves a private snapshot so status remains indeterminate', async (t) => {
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyblos-tunnel-cleanup-'),
  );
  t.after(() => rm(home, { recursive: true, force: true }));
  const upstream = await syntheticBuyer();
  t.after(() => upstream.close());
  const environment = {
    GYBLOS_HOME: home,
    GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'synthetic-token',
  };
  const layout = buyerTunnelLayout(environment);
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(
          new URL('./support/buyer-tunnel-retention.ts', import.meta.url),
        ),
        'unconfirmed',
        '0',
        String(upstream.port),
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, ...environment },
        timeout: 10000,
      },
    ),
    { code: 1, stderr: /TUNNEL_CONNECTOR_EXITED/ },
  );
  const unresolved = await readFile(layout.state, 'utf8');
  const entry = fileURLToPath(
    new URL('../apps/node/src/bin.ts', import.meta.url),
  );
  const retry = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      entry,
      'buyer',
      'tunnel',
      'start',
      '--public-url',
      'https://retry.invalid',
    ],
    {
      env: {
        ...process.env,
        ...environment,
        GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: '!',
      },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /TUNNEL_TOKEN_UNAVAILABLE/);
  assert.equal(await readFile(layout.state, 'utf8'), unresolved);
  await assert.rejects(
    superviseTunnel(
      {
        port: 0,
        upstreamPort: upstream.port,
        publicUrl: 'https://retry.invalid',
      },
      { environment, out: () => {}, err: () => {} },
      () => ({
        exited: Promise.resolve(TUNNEL_CODES.ACQUIRE),
        async stop() {},
      }),
    ),
    /TUNNEL_ACQUISITION_FAILED/,
  );
  assert.equal(await readFile(layout.state, 'utf8'), unresolved);
  const launched = gatewayLatch<void>();
  const workerExit = gatewayLatch<typeof TUNNEL_CODES.ACQUIRE>();
  const restarting = superviseTunnel(
    {
      port: 0,
      upstreamPort: upstream.port,
      publicUrl: 'https://retry.invalid',
    },
    { environment, out: () => {}, err: () => {} },
    () => {
      launched.resolve();
      return {
        exited: workerExit.promise,
        async stop() {
          workerExit.resolve(TUNNEL_CODES.ACQUIRE);
        },
      };
    },
  );
  try {
    await Promise.race([launched.promise, restarting]);
    for (
      let sample = 0;
      (await readFile(layout.state, 'utf8')) === unresolved;
      sample++
    ) {
      assert.ok(sample < 100, 'replacement has not published its instance');
      await delay(25);
    }
    await Promise.all([stopTunnel(layout), restarting]);
  } finally {
    workerExit.resolve(TUNNEL_CODES.ACQUIRE);
    await restarting.catch(() => {});
  }
  assert.equal(await readFile(layout.state, 'utf8'), unresolved);
  await assert.rejects(readTunnelState(layout), /TUNNEL_STATE_UNAVAILABLE/);
});
