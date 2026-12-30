import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants, createReadStream } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import { verifyManifestLineage } from '@gyblos/engine-ollama/artifacts';
import { MODEL } from '@gyblos/engine-ollama/constants';
import { createOllamaEngine } from '@gyblos/engine-ollama/engine';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { FREE_CHAT_ROLES, MODEL_IDS } from '@gyblos/protocol/constants';
import { pinnedTokenizer } from '@gyblos/protocol/models';

export const contextTokens = 2048;
export const modelId = MODEL_IDS.QWEN3_0_6B;
export const benchmarkMessages = [
  {
    role: FREE_CHAT_ROLES.USER,
    content:
      'Write the word blue 200 times separated by single spaces. No introduction or punctuation.',
  },
];
export async function tokenizer() {
  const pin = pinnedTokenizer(modelId);
  assert.ok(pin);
  const path = process.env.GYBLOS_LAB_QWEN3_TOKENIZER;
  assert.ok(path);
  return createModelTokenizer(
    {
      tokenizer: await readFile(join(path, 'tokenizer.json'), 'utf8'),
      config: await readFile(join(path, 'tokenizer_config.json'), 'utf8'),
    },
    pin,
  );
}

async function stage(home: string) {
  const source = process.env.OLLAMA_MODELS;
  assert.ok(source);
  const relative = join(
    'manifests',
    'registry.ollama.ai',
    'library',
    'qwen3',
    '0.6b',
  );
  const manifest = await readFile(join(source, relative));
  const blob = (hash: string) => join('blobs', hash.replace(':', '-'));
  const verified = await verifyManifestLineage(
    manifest,
    MODEL.digest,
    (digest) => readFile(join(source, blob(digest))),
  );
  const bytes =
    createHash('sha256').update(manifest).digest('hex') === MODEL.digest
      ? manifest
      : await readFile(join(source, blob('sha256:' + MODEL.digest)));
  const target = join(home, 'models');
  await mkdir(dirname(join(target, relative)), { recursive: true });
  await mkdir(join(target, 'blobs'));
  await writeFile(join(target, relative), bytes);
  for (const item of [verified.config, ...verified.layers]) {
    const path = blob(item.digest);
    await copyFile(
      join(source, path),
      join(target, path),
      constants.COPYFILE_FICLONE,
    );
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(join(target, path)))
      digest.update(chunk);
    assert.equal('sha256:' + digest.digest('hex'), item.digest);
  }
  const weights = verified.layers.find(
    (item) => item.mediaType === 'application/vnd.ollama.image.model',
  );
  assert.ok(weights);
  return { target, file: join(target, blob(weights.digest)) };
}

export function qwenBase(ollama: boolean) {
  return 'http://127.0.0.1:' + (ollama ? '18570' : '18571');
}

export async function launch(
  t: TestContext,
  ollama: boolean,
  benchmark?: { slots: number; timeoutMs: number; context?: number },
) {
  const slots = benchmark?.slots ?? 2;
  const context = benchmark?.context ?? contextTokens;
  const home = await mkdtemp(join(tmpdir(), 'gyb-qwen3-'));
  const { target, file } = await stage(home).catch(async (error: unknown) => {
    await rm(home, { recursive: true, force: true });
    throw error;
  });
  const base = qwenBase(ollama);
  const port = new URL(base).port;
  const child = spawn(
    ollama ? 'ollama' : 'llama-server',
    ollama
      ? ['serve']
      : [
          '--model',
          file,
          '--alias',
          modelId,
          '--host',
          '127.0.0.1',
          '--port',
          port,
          '--parallel',
          String(slots),
          '--ctx-size',
          String(context * slots),
          ...(benchmark ? ['--temp', '0', '--seed', '42'] : []),
          '--jinja',
          '--chat-template-kwargs',
          '{"enable_thinking":false}',
        ],
    {
      env: {
        HOME: home,
        PATH: process.env.PATH,
        OLLAMA_HOST: base,
        OLLAMA_MODELS: target,
        OLLAMA_NO_CLOUD: '1',
        OLLAMA_NUM_PARALLEL: String(slots),
        OLLAMA_NOPRUNE: '1',
      },
      stdio: 'ignore',
      timeout: benchmark?.timeoutMs ?? 220000,
    },
  );
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(home, { recursive: true, force: true });
  });
  const engine = ollama
    ? createOllamaEngine(base, fetch, { contextTokens: context })
    : createOpenAiEngine({
        base: base + '/v1',
        model: modelId,
        contextTokens: context,
        recountable: true,
        thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
      });
  for (let index = 0; index < 120; index++) {
    assert.equal(child.exitCode, null);
    const description = await engine.describe().catch(() => undefined);
    if (description) {
      assert.equal(description.contextTokens, context);
      if (ollama) assert.equal(description.digest, MODEL.digest);
      return engine;
    }
    await delay(200);
  }
  return assert.fail('Local pinned engine unavailable');
}
