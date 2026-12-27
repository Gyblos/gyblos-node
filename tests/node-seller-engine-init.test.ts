import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { USAGE } from '@gyblos/node-app/cli';
import { sellerSettings } from '@gyblos/node/seller-settings';

import { configOf, inDirectory, run } from './support/init-fixture';
import { FAKE_SECRET } from './support/node-config-fixtures';

const upstream = 'Qwen3.6-35B-A3B';
const openai = [
  '--engine',
  'openai',
  '--url',
  'http://127.0.0.1:8000/v1',
  '--model',
  'qwen3.6-35b-a3b',
  '--upstream-model',
  upstream,
  '--context-tokens',
  '65536',
  '--api-key-env',
  'none',
  '--no-publish',
];

for (const mode of ['iroh', 'https', 'both'] as const)
  void test(
    'a single seller init prepares one free vLLM slot with chat template reasoning off over ' +
      mode,
    () =>
      inDirectory(async (directory) => {
        const result = await run(directory, [
          ...openai,
          '--transport',
          mode,
          ...(mode === 'iroh'
            ? []
            : ['--https-origin', 'https://infer.example.com']),
          '--thinking',
          'chat_template',
          '--max-concurrent-requests',
          '1',
          '--daily-cap',
          '200000',
          '--per-buyer-cap',
          '50000',
          '--json',
        ]);
        assert.equal(result.code, 0, result.output);
        assert.deepEqual(result.questions, []);
        const { file } = await configOf(join(directory, 'config.toml'));
        const settings = sellerSettings(file, {});
        assert.equal(settings.transportMode, mode);
        assert.equal(settings.limits.maxConcurrentRequests, 1);
        assert.equal(file.discovery?.publish, false);
        assert.equal(file.offers.length, 1);
        const offer = file.offers[0]!;
        assert.equal(offer.engine.thinking, 'chat_template');
        assert.equal(offer.engine.upstreamModel, upstream);
        assert.equal(offer.engine.contextTokens, 65536);
        assert.equal(offer.engine.apiKeyEnv, undefined);
        assert.deepEqual(offer.reasoning, ['off']);
        assert.equal(offer.pricing.kind, 'free');
        assert.doesNotMatch(result.output, /infer\.example\.com/i);
      }),
  );

void test('the shared request limit is also available on Ollama and thinking stays optional', () =>
  inDirectory(async (directory) => {
    const result = await run(directory, [
      '--engine',
      'ollama',
      '--max-concurrent-requests',
      '2',
    ]);
    assert.equal(result.code, 0, result.output);
    const { file } = await configOf(join(directory, 'config.toml'));
    assert.equal(file.limits?.maxConcurrentRequests, 2);
    assert.equal(file.offers[0]?.engine.thinking, undefined);
    assert.match(USAGE, /--thinking/);
    assert.match(USAGE, /--max-concurrent-requests/);
  }));

void test('invalid capacity, incompatible engines and unknown thinking switches never create a file or leak values', () =>
  inDirectory(async (directory) => {
    for (const flags of [
      ...['0', '-1', '2.5', '1000000000', FAKE_SECRET].map((value) => [
        '--max-concurrent-requests',
        value,
      ]),
      ['--engine', 'ollama', '--thinking', 'chat_template'],
      [...openai, '--thinking', FAKE_SECRET],
      [...openai, '--thinking', ''],
    ]) {
      const result = await run(directory, flags);
      assert.notEqual(result.code, 0);
      assert.equal(result.output.includes(FAKE_SECRET), false);
      assert.deepEqual(await readdir(directory), []);
    }
  }));
