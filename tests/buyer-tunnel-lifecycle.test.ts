import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { superviseTunnel } from '@gyblos/buyer/gateway-tunnel';
import {
  TUNNEL_CODES,
  type TunnelCode,
} from '@gyblos/buyer/gateway-tunnel-constants';
import { readTunnelState } from '@gyblos/buyer/gateway-tunnel-state';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';

import {
  gatewayLatch,
  syntheticBuyer,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

const entry = fileURLToPath(
  new URL('../apps/node/src/bin.ts', import.meta.url),
);
const canary = 'synthetic-connector-secret';
async function command(home: string, args: string[], subcommand = 'tunnel') {
  const child = spawn(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      entry,
      'buyer',
      subcommand,
      ...args,
    ],
    {
      env: { ...process.env, GYBLOS_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (data: Buffer) => {
    output += data.toString();
  });
  child.stderr.on('data', (data: Buffer) => {
    output += data.toString();
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  assert.equal(code, 0, output);
  return output;
}

void test('a supervised tunnel reports connector readiness, reuses the token and closes the gateway before the connector', async (t) => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'gyblos-tunnel-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const upstream = await syntheticBuyer();
  t.after(() => upstream.close());
  const environment: NodeJS.ProcessEnv = {
    GYBLOS_HOME: home,
    GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: canary,
  };
  const options = {
    publicUrl: 'https://gateway.example.invalid',
    port: 0,
    upstreamPort: upstream.port,
  };
  const layout = buyerTunnelLayout(environment);
  for (let run = 0; run < 2; run++) {
    const started = gatewayLatch<(ready: boolean) => void>();
    const stopped = gatewayLatch<TunnelCode>();
    const lines: string[] = [];
    let port = 0;
    const supervisor = superviseTunnel(
      options,
      {
        environment,
        out: (text) => {
          lines.push(text);
        },
        err: (text) => {
          lines.push(text);
        },
      },
      (token, _env, ready) => {
        assert.equal(token, canary);
        started.resolve(ready);
        return {
          exited: stopped.promise,
          async stop() {
            const refusing = await fetch(`http://127.0.0.1:${port}/healthz`);
            assert.equal(refusing.status, 503);
            assert.match(await refusing.text(), /GATEWAY_SHUTTING_DOWN/);
            stopped.resolve(TUNNEL_CODES.EXIT);
          },
        };
      },
    );
    const ready = await Promise.race([
      started.promise,
      supervisor.then(() => {
        throw new Error('early exit');
      }),
    ]);
    try {
      const before = await command(home, ['status', '--json']);
      assert.equal(JSON.parse(before).ready, false);
      ready(true);
      await delay(500);
      const gatewayStatus = JSON.parse(
        await command(home, ['status', '--json'], 'gateway'),
      );
      assert.equal(gatewayStatus.exposure.mode, 'public');
      assert.match(
        await command(home, ['status'], 'gateway'),
        /Exposure: public/,
      );
      const report: unknown = JSON.parse(
        await command(home, ['status', '--json']),
      );
      assert.ok(
        report &&
          typeof report === 'object' &&
          'port' in report &&
          typeof report.port === 'number',
      );
      port = report.port;
      assert.ok('ready' in report && report.ready === true);
      assert.ok(
        'publicUrl' in report && report.publicUrl === options.publicUrl,
      );
      assert.ok(!JSON.stringify(report).includes(canary));
      assert.ok(!(await readFile(layout.state, 'utf8')).includes(canary));
      await command(home, ['stop']);
      await supervisor;
      assert.deepEqual(JSON.parse(await command(home, ['status', '--json'])), {
        running: false,
      });
      assert.ok(!lines.join('').includes(canary));
    } finally {
      stopped.resolve(TUNNEL_CODES.EXIT);
      await supervisor.catch(() => {});
    }
    delete environment.GYBLOS_CLOUDFLARE_TUNNEL_TOKEN;
  }
});

void test('the connector waits for readiness beyond process survival and exits on parent IPC loss', async (t) => {
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyblos-tunnel-ipc-'),
  );
  t.after(() => rm(home, { recursive: true, force: true }));
  const worker = fileURLToPath(
    new URL('./support/buyer-tunnel-worker.ts', import.meta.url),
  );
  const child = spawn(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), worker, 'worker', home],
    {
      env: {
        ...process.env,
        GYBLOS_HOME: home,
        GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: canary,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  const start = performance.now();
  const seen: unknown[] = [];
  let output = '';
  child.stdout?.on('data', (bytes: Buffer) => {
    output += bytes.toString();
  });
  child.stderr?.on('data', (bytes: Buffer) => {
    output += bytes.toString();
  });
  child.on('message', (message: unknown) => {
    seen.push(message);
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  try {
    await delay(1600);
    assert.deepEqual(seen, []);
    while (
      !seen.length &&
      child.exitCode === null &&
      performance.now() - start < 10000
    )
      await delay(50);
    assert.deepEqual(seen, [{ ready: true }]);
    const pid = Number(await readFile(join(home, 'connector-pid'), 'utf8'));
    child.disconnect();
    assert.equal(await closed, 0);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(output, '');
  } finally {
    if (child.connected) child.disconnect();
    await closed;
  }
});

void test('tunnel status reports the starting supervisor while the gateway verifies its buyer', async (t) => {
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyblos-tunnel-starting-'),
  );
  t.after(() => rm(home, { recursive: true, force: true }));
  const upstream = await syntheticBuyer({ mode: UPSTREAM_MODES.SILENT });
  t.after(() => upstream.close());
  const output: string[] = [];
  const environment = {
    GYBLOS_HOME: home,
    GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: canary,
  };
  const result = superviseTunnel(
    {
      publicUrl: 'https://gateway.example.invalid',
      port: 0,
      upstreamPort: upstream.port,
    },
    {
      environment,
      out: (text) => {
        output.push(text);
      },
      err: (text) => {
        output.push(text);
      },
    },
    () => {
      throw new Error('unexpected connector startup');
    },
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  const ended = result.then((error) => {
    throw error ?? new Error('unexpected supervisor exit');
  });
  try {
    const deadline = performance.now() + 5000;
    while (!upstream.received.length) {
      assert.ok(
        performance.now() < deadline,
        'buyer verification did not start',
      );
      await Promise.race([ended, delay(10)]);
    }
    const state = await Promise.race([
      ended,
      readTunnelState(buyerTunnelLayout(environment)),
    ]);
    assert.ok(
      state,
      'expected an advancing heartbeat during buyer verification',
    );
    assert.equal(state.draining, false);
    assert.equal(state.ready, false);
  } finally {
    await ended.catch(() => {});
    assert.match(String(await result), /GATEWAY_UPSTREAM_UNVERIFIED/);
  }
});

void test(
  'pending foreground notices remain bounded while the supervisor heartbeats and stops',
  { timeout: 15000 },
  async (t) => {
    const { foregroundNotice } =
      await import('@gyblos/node-app/buyer-tunnel-output');
    const home = await mkdtemp(
      join(await realpath(tmpdir()), 'gyblos-tunnel-stalled-'),
    );
    t.after(() => rm(home, { recursive: true, force: true }));
    const buyer = await syntheticBuyer();
    t.after(() => buyer.close());
    const started = gatewayLatch<(ready: boolean) => void>();
    const exited = gatewayLatch<TunnelCode>();
    const callbacks: Array<() => void> = [];
    const stalled = (_fd: number, _text: string, done: () => void) => {
      callbacks.push(done);
    };
    const out = foregroundNotice(1, stalled);
    const err = foregroundNotice(2, stalled);
    const environment = {
      GYBLOS_HOME: home,
      GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: canary,
    };
    let stopped = false;
    const supervisor = superviseTunnel(
      {
        port: 0,
        upstreamPort: buyer.port,
        publicUrl: 'https://gateway.example.invalid',
      },
      { environment, out, err },
      (_token, _env, ready) => {
        started.resolve(ready);
        return {
          exited: exited.promise,
          async stop() {
            stopped = true;
            exited.resolve(TUNNEL_CODES.EXIT);
          },
        };
      },
    );
    try {
      const ready = await Promise.race([
        started.promise,
        supervisor.then(() => {
          throw new Error('unexpected supervisor exit');
        }),
      ]);
      for (let i = 0; i < 16; i++) {
        ready(false);
        ready(true);
      }
      const state = await readTunnelState(buyerTunnelLayout(environment));
      assert.equal(state?.ready, true);
      assert.equal(callbacks.length, 2);
      await command(home, ['stop']);
      await supervisor;
      assert.equal(stopped, true);
    } finally {
      exited.resolve(TUNNEL_CODES.EXIT);
      for (const done of callbacks) done();
      await supervisor.catch(() => {});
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
    GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: canary,
  };
  const layout = buyerTunnelLayout(environment);
  await assert.rejects(
    superviseTunnel(
      {
        port: 0,
        upstreamPort: upstream.port,
        publicUrl: 'https://fixture.invalid',
      },
      { environment, out: () => {}, err: () => {} },
      () => ({
        exited: Promise.resolve(TUNNEL_CODES.EXIT),
        async stop() {
          throw new Error('synthetic cleanup failure');
        },
      }),
    ),
    /TUNNEL_CONNECTOR_EXITED/,
  );
  const unresolved = await readFile(layout.state, 'utf8');
  const { spawnSync } = await import('node:child_process');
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
  await assert.rejects(readTunnelState(layout), /TUNNEL_STATE_UNAVAILABLE/);
});
