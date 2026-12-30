import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';

async function replica(t: TestContext, width: number, port: number) {
  const model = 'local-gguf';
  const path = process.env.GYBLOS_LAB_GGUF;
  assert.ok(path);

  const base = 'http://127.0.0.1:' + port;
  const home = await mkdtempDisposable(join(tmpdir(), 'gyb-resident-'));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.use(home);
  const child = spawn(
    'llama-server',
    [
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--model',
      path,
      '--alias',
      model,
      '--parallel',
      String(width),
      '--metrics',
      '--ctx-size',
      String(width * 128),
      '--threads',
      '4',
      '--threads-batch',
      '4',
      '--threads-http',
      String(width + 12),
      '--cache-ram',
      '0',
      '--no-webui',
    ],
    {
      env: {
        HOME: home.path,
        PATH: process.env.PATH,
      },
      stdio: 'ignore',
      timeout: 600000,
    },
  );
  const exited = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  cleanup.defer(async () => {
    if (
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    )
      child.kill();
    await exited;
  });
  await once(child, 'spawn');
  const engine = createOpenAiEngine({
    base: base + '/v1',
    model,
    contextTokens: 128,
    recountable: false,
  });
  for (let n = 0; n < 300; n++) {
    assert.equal(child.exitCode, null);
    if (await engine.describe().catch(() => undefined)) break;
    await delay(200);
  }
  assert.equal(child.exitCode, null);
  const count = async () => {
    const r = await fetch(base + '/metrics', {
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(r.ok);
    const value = (await r.text()).match(
      /^llamacpp:requests_processing (\d+)/m,
    )?.[1];
    assert.ok(value, 'Missing engine concurrency metric');
    return Number(value);
  };
  assert.equal(await count(), 0);
  return { engine, count };
}

export async function residentServer(t: TestContext, width: number) {
  assert.ok([2, 8, 16, 32, 128, 500].includes(width));
  const slots = width === 500 ? 250 : width;
  const engines = await Promise.all(
    Array.from({ length: width / slots }, (_, index) =>
      replica(t, slots, 18550 + index),
    ),
  );
  let peak = 0;
  const sample = async () => {
    const resident = await Promise.all(engines.map((engine) => engine.count()));
    peak = Math.max(
      peak,
      resident.reduce((sum, n) => sum + n, 0),
    );
  };
  return {
    at: (index: number) => engines[index % engines.length]!.engine,
    sample,
    peak: () => peak,
    reset() {
      peak = 0;
    },
  };
}
