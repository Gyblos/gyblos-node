import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposable } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';

async function checkPort(base: string) {
  await using probe = createServer();
  probe.listen(Number(new URL(base).port), '127.0.0.1');
  await once(probe, 'listening');
}

export async function engineFixture(t: TestContext, prefix: string) {
  await using setup = new AsyncDisposableStack();
  const { path } = setup.use(await mkdtempDisposable(join(tmpdir(), prefix)));
  t.signal.throwIfAborted();
  const cleanup = setup.move();
  t.after(() => cleanup.disposeAsync());
  return {
    path,
    async start(
      base: string,
      ollama: boolean,
      args: string[],
      models: string | undefined,
      slots: number,
      timeout: number,
    ) {
      await checkPort(base);
      t.signal.throwIfAborted();
      const child = spawn(ollama ? 'ollama' : 'llama-server', args, {
        env: {
          HOME: path,
          TMPDIR: path,
          PATH: process.env.PATH,
          OLLAMA_HOST: base,
          OLLAMA_MODELS: models,
          OLLAMA_NO_CLOUD: '1',
          OLLAMA_NUM_PARALLEL: String(slots),
          OLLAMA_NOPRUNE: '1',
        },
        stdio: 'ignore',
        timeout,
      });
      const closed = new Promise<void>((resolve) =>
        child.once('close', () => resolve()),
      );
      const running = () =>
        child.pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null;
      cleanup.defer(async () => {
        if (!running()) return closed;
        child.kill();
        const timer = setTimeout(() => {
          if (running()) child.kill('SIGKILL');
        }, 10000);
        try {
          await closed;
        } finally {
          clearTimeout(timer);
        }
      });
      await once(child, 'spawn');
      return child;
    },
  };
}

export async function localEngine(
  t: TestContext,
  ollama: boolean,
  second = false,
) {
  return (await localEngineEndpoint(t, ollama, second)).engine;
}
export async function localEngineEndpoint(
  t: TestContext,
  ollama: boolean,
  second = false,
) {
  const port = ollama ? '18499' : second ? '18497' : '18498';
  const base = 'http://127.0.0.1:' + port;
  const model = ollama ? 'qwen2.5:0.5b' : 'local-gguf';
  const file = process.env.GYBLOS_LAB_GGUF;
  assert.ok(file);
  const fixture = await engineFixture(t, 'gyb-engine-');
  const child = await fixture.start(
    base,
    ollama,
    ollama
      ? ['serve']
      : [
          '--model',
          file,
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
    process.env.OLLAMA_MODELS,
    2,
    180000,
  );
  const engine = createOpenAiEngine({
    base: base + '/v1',
    model,
    contextTokens: 2048,
    recountable: false,
    ...(!ollama && { thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE }),
  });
  for (let i = 0; i < 120; i++) {
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    if (await engine.describe().catch(() => undefined)) {
      assert.equal(child.exitCode, null);
      assert.equal(child.signalCode, null);
      return { engine, model, base: base + '/v1' };
    }
    await delay(200);
  }
  throw new Error('Engine failed to start');
}

export function localVllm() {
  return createOpenAiEngine({
    base: 'http://127.0.0.1:18541/v1',
    model: 'local-qwen',
    contextTokens: 1024,
    recountable: false,
    thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
  });
}
