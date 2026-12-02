import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { GATEWAY_STARTUP_CODES } from '@gyblos/buyer/gateway-constants';
import { run, type GatewayCliIo } from '@gyblos/node-app/buyer-gateway-cli';
import { STOP_MESSAGE } from '@gyblos/runtime/process';

import {
  gatewayLatch,
  syntheticBuyer,
  UPSTREAM_MODES,
} from './support/buyer-gateway-upstream';

const CANARY = 'gateway-canary-7f3a1c';
const EXECUTABLE = fileURLToPath(
  new URL('../apps/node/src/bin.ts', import.meta.url),
);

async function home(t: test.TestContext) {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'gyblos-gateway-cli-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function io(directory: string) {
  const out: string[] = [];
  const err: string[] = [];
  const value: GatewayCliIo = {
    out: { write: (text: string) => out.push(text) },
    err: { write: (text: string) => err.push(text) },
    environment: { GYBLOS_HOME: directory, GYBLOS_RELAY_TOKEN: CANARY },
  };
  return { out, err, io: value };
}

function controlledShutdown() {
  let stop: () => void = () => {};
  const signalled = new Promise<void>((resolve) => {
    stop = resolve;
  });
  return { stop, shutdown: () => ({ signalled, dispose() {} }) };
}

const oneJson = (lines: string[]) => {
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.endsWith('\n'));
  return JSON.parse(lines[0]!) as Record<string, unknown>;
};

void test('help, unknown commands and invalid flags never start anything', async (t) => {
  const directory = await home(t);
  const help = io(directory);
  assert.equal(await run(['--help'], help.io), 0);
  assert.match(help.out.join(''), /gyblos buyer gateway start/);
  const unknown = io(directory);
  assert.equal(await run(['stop'], unknown.io), 1);
  assert.match(unknown.err.join(''), /^Usage: gyblos buyer gateway/);
  for (const args of [
    ['start', '--port', 'abc', '--json'],
    ['start', '--nope', '--json'],
    ['status', '--port', '4034', '--json'],
    ['start', 'extra', '--json'],
  ]) {
    const invalid = io(directory);
    assert.equal(await run(args, invalid.io), 1, args.join(' '));
    assert.deepEqual(oneJson(invalid.out), {
      ok: false,
      code: GATEWAY_STARTUP_CODES.OPTIONS,
    });
    assert.match(invalid.err.join(''), /^GATEWAY_OPTIONS_INVALID: /);
  }
  assert.deepEqual(await readdir(directory), []);
});

void test('status includes the configured exposure in JSON and human output', async (t) => {
  const directory = await home(t);
  const json = io(directory);
  assert.equal(await run(['status', '--json'], json.io), 0);
  const report = oneJson(json.out);
  assert.equal(report.running, false);
  assert.ok(report.exposure && typeof report.exposure === 'object');
  assert.deepEqual(report.exposure, {
    mode: 'local',
    listenHost: '127.0.0.1',
    reachableFromInternet: false,
    personalComputer:
      'personalComputer' in report.exposure && report.exposure.personalComputer,
    reasons: ['Only the loopback listener is configured.'],
  });
  assert.ok(
    'personalComputer' in report.exposure &&
      typeof report.exposure.personalComputer === 'boolean',
  );
  const human = io(directory);
  assert.equal(await run(['status'], human.io), 0);
  assert.match(human.out.join(''), /Exposure: local.*127\.0\.0\.1/);
  assert.match(
    human.out.join(''),
    /Only the loopback listener is configured\./,
  );
});

void test('a start in front of a buyer without a token fails with a code and a static hint', async (t) => {
  const directory = await home(t);
  const upstream = await syntheticBuyer({ mode: UPSTREAM_MODES.FREE });
  t.after(() => upstream.close());
  const json = io(directory);
  assert.equal(
    await run(
      [
        'start',
        '--port',
        '0',
        '--upstream-port',
        String(upstream.port),
        '--json',
      ],
      json.io,
    ),
    1,
  );
  assert.deepEqual(oneJson(json.out), {
    ok: false,
    code: GATEWAY_STARTUP_CODES.UPSTREAM_UNVERIFIED,
  });
  assert.match(json.err.join(''), /^GATEWAY_UPSTREAM_UNVERIFIED: /);
  assert.equal(json.err.length, 1);
  assert.doesNotMatch(json.out.join('') + json.err.join(''), /canary/);
  assert.doesNotMatch(json.err.join(''), new RegExp(String(upstream.port)));
});

void test('start serves until stopped, then status shows it gone', async (t) => {
  const directory = await home(t);
  const upstream = await syntheticBuyer();
  t.after(() => upstream.close());
  const started = io(directory);
  const control = controlledShutdown();
  const running = run(
    [
      'start',
      '--port',
      '0',
      '--upstream-port',
      String(upstream.port),
      '--json',
    ],
    started.io,
    control.shutdown,
  );
  while (started.out.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 10));
  const ready = oneJson(started.out);
  assert.equal(ready.ok, true);
  assert.equal(ready.upstreamPort, upstream.port);
  assert.match(String(ready.url), /^http:\/\/127\.0\.0\.1:\d+$/);
  const status = io(directory);
  assert.equal(await run(['status', '--json'], status.io), 0);
  assert.equal(oneJson(status.out).running, true);
  control.stop();
  assert.equal(await running, 0);
  assert.equal(ready.sharing, started.err[0]!.trim());
  assert.match(started.err[0]!, /^Sharing: /);
  assert.equal(started.err.length, 1);
  const after = io(directory);
  assert.equal(await run(['status', '--json'], after.io), 0);
  assert.equal(oneJson(after.out).running, false);
});

void test('the gyblos executable routes the gateway commands and stops on request', async (t) => {
  const directory = await home(t);
  const env = {
    ...process.env,
    GYBLOS_HOME: directory,
    GYBLOS_RELAY_TOKEN: CANARY,
  };
  const status = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      EXECUTABLE,
      'buyer',
      'gateway',
      'status',
      '--json',
    ],
    { cwd: directory, env, encoding: 'utf8' },
  );
  assert.equal(status.status, 0);
  assert.equal(JSON.parse(status.stdout).running, false);
  const upstream = await syntheticBuyer();
  t.after(() => upstream.close());
  const child = spawn(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      EXECUTABLE,
      'buyer',
      'gateway',
      'start',
      '--port',
      '0',
      '--upstream-port',
      String(upstream.port),
      '--json',
    ],
    { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  );
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', (text: string) => {
    stdout += text;
  });
  child.stderr!.setEncoding('utf8').on('data', (text: string) => {
    stderr += text;
  });
  const exited = once(child, 'exit');
  while (!stdout.includes('\n') && child.exitCode === null)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const ready = JSON.parse(stdout) as { ok: boolean; url: string };
  assert.equal(ready.ok, true);
  const health = await fetch(`${ready.url}/healthz`);
  assert.equal(health.status, 200);
  child.send(STOP_MESSAGE);
  const [code] = await exited;
  assert.equal(code, 0);
  assert.equal(stdout.trim().split('\n').length, 1);
  assert.doesNotMatch(stdout + stderr, /canary/);
  assert.deepEqual(await readdir(join(directory, 'buyer-gateway')), [
    'diagnostics',
  ]);
});

void test('an async stderr failure disables that output while an upstream request finishes', async (t) => {
  const directory = await home(t);
  const lines: string[] = [];
  const pipeWrite = gatewayLatch<(error: Error) => void>();
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      pipeWrite.resolve(callback);
    },
  });
  const upstream = await syntheticBuyer();
  t.after(() => upstream.close());
  const stopping = controlledShutdown();
  const ready = gatewayLatch<string>();
  const active = gatewayLatch<void>();
  const finish = gatewayLatch<void>();
  upstream.setHandler(async (_req, res) => {
    active.resolve();
    await finish.promise;
    res.end('done');
  });
  const completion = run(
    [
      'start',
      '--json',
      '--port',
      '0',
      '--upstream-port',
      String(upstream.port),
    ],
    {
      environment: { GYBLOS_HOME: directory },
      out: { write: (line) => ready.resolve(line) },
      err: stream,
    },
    stopping.shutdown,
  );
  const parsed: unknown = JSON.parse(await ready.promise);
  assert.ok(
    parsed &&
      typeof parsed === 'object' &&
      'url' in parsed &&
      typeof parsed.url === 'string',
  );
  const call = fetch(parsed.url + '/v1/models', {
    headers: { 'x-api-key': 'gyb_' + 'K'.repeat(43) },
  });
  await active.promise;
  const before = lines.length;
  try {
    assert.ok(stream.listenerCount('error') > 0);
    const errored = new Promise<void>((resolve) =>
      stream.once('close', resolve),
    );
    (await pipeWrite.promise)(new Error('synthetic pipe failure'));
    await errored;
  } finally {
    finish.resolve();
    stopping.stop();
    await completion;
  }
  assert.equal(await (await call).text(), 'done');
  assert.equal(lines.length, before);
});

void test('a healthy backpressured stderr queues the sharing disclosure exactly once', async (t) => {
  const directory = await home(t);
  const upstream = await syntheticBuyer();
  t.after(() => upstream.close());
  const control = controlledShutdown();
  const ready = gatewayLatch<void>();
  const unblock = gatewayLatch<void>();
  const lines: string[] = [];
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _enc, callback) {
      lines.push(chunk.toString());
      void unblock.promise.then(() => callback());
    },
  });
  stream.write('prior output');
  assert.equal(stream.writableNeedDrain, true);
  const completion = run(
    ['start', '--port', '0', '--upstream-port', String(upstream.port)],
    {
      environment: { GYBLOS_HOME: directory },
      out: { write: () => ready.resolve() },
      err: stream,
    },
    control.shutdown,
  );
  await ready.promise;
  unblock.resolve();
  await new Promise<void>((resolve) => stream.end(resolve));
  control.stop();
  assert.equal(await completion, 0);
  assert.equal(lines.filter((line) => line.startsWith('Sharing:')).length, 1);
});
