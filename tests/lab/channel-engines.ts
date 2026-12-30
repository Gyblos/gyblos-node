import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';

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
  const home = await mkdtemp(join(tmpdir(), 'gyb-engine-'));
  const port = ollama ? '18499' : second ? '18497' : '18498';
  const base = 'http://127.0.0.1:' + port;
  const model = ollama ? 'qwen2.5:0.5b' : 'local-gguf';
  const file = process.env.GYBLOS_LAB_GGUF;
  assert.ok(file);
  const child = spawn(
    ollama ? 'ollama' : 'llama-server',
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
    {
      env: {
        HOME: home,
        PATH: process.env.PATH,
        OLLAMA_HOST: base,
        OLLAMA_MODELS: process.env.OLLAMA_MODELS,
        OLLAMA_NO_CLOUD: '1',
        OLLAMA_NUM_PARALLEL: '2',
        OLLAMA_NOPRUNE: '1',
      },
      stdio: 'ignore',
      timeout: 180000,
    },
  );
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  const engine = createOpenAiEngine({
    base: base + '/v1',
    model,
    contextTokens: 2048,
    recountable: false,
    ...(!ollama && { thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE }),
  });
  for (let i = 0; i < 120; i++) {
    assert.equal(child.exitCode, null);
    if (await engine.describe().catch(() => undefined))
      return { engine, model, base: base + '/v1' };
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
