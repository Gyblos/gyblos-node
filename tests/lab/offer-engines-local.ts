import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposable } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createOpenAiEngine } from '@gyblos/engine-openai/engine';

const homes = new AsyncDisposableStack();
after(() => homes.disposeAsync());

export async function localHome() {
  return homes.use(await mkdtempDisposable(join(tmpdir(), 'gyb-offer-'))).path;
}

export async function startLocal(
  t: TestContext,
  home: string,
  port: string,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) {
  const probe = createServer();
  t.after(async () => {
    if (probe.listening) await probe[Symbol.asyncDispose]();
  });
  probe.listen(Number(port), '127.0.0.1');
  await once(probe, 'listening');
  await probe[Symbol.asyncDispose]();
  const child = spawn(command, args, {
    cwd: home,
    env: { ...env, HOME: home, TMPDIR: home, PATH: process.env.PATH },
    stdio: 'ignore',
    timeout: 180_000,
  });
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  t.after(async () => {
    if (
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    )
      child.kill();
    const timeout = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL');
    }, 10_000);
    try {
      await closed;
    } finally {
      clearTimeout(timeout);
    }
  });
  await once(child, 'spawn');
  return child;
}
function localGguf() {
  const file = process.env.GYBLOS_LAB_GGUF;
  assert.ok(file);
  return file;
}

export async function localEngineEndpoint(t: TestContext, ollama: boolean) {
  const home = await localHome();
  const port = ollama ? '18499' : '18498';
  const base = 'http://127.0.0.1:' + port;
  const model = ollama ? 'qwen2.5:0.5b' : 'local-gguf';
  const child = await startLocal(
    t,
    home,
    port,
    ollama ? 'ollama' : 'llama-server',
    ollama
      ? ['serve']
      : [
          '--model',
          localGguf(),
          '--alias',
          model,
          '--host',
          '127.0.0.1',
          '--port',
          port,
          '--parallel',
          '2',
          '--ctx-size',
          '4096',
        ],
    {
      OLLAMA_HOST: base,
      OLLAMA_MODELS: process.env.OLLAMA_MODELS,
      OLLAMA_NO_CLOUD: '1',
      OLLAMA_NUM_PARALLEL: '2',
      OLLAMA_NOPRUNE: '1',
    },
  );
  const engine = createOpenAiEngine({
    base: base + '/v1',
    model,
    contextTokens: 2048,
    recountable: false,
  });
  for (let i = 0; i < 120; i++) {
    assert.equal(child.exitCode, null);
    if (await engine.describe().catch(() => undefined))
      return { model, base: base + '/v1' };
    await delay(200);
  }
  throw new Error('Engine failed to start');
}
