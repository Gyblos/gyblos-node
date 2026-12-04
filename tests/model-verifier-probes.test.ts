import assert from 'node:assert/strict';
import test from 'node:test';

import { main } from '@gyblos/model-verifier/main';

void test('calibrate-probes collects separate reference rounds and records the sampling condition', async (t) => {
  const calls: unknown[] = [];
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url: URL, init?: RequestInit) => {
    if (url.pathname === '/api/tags')
      return Response.json({
        models: [
          {
            name: 'qwen3:0.6b',
            digest: 'ab'.repeat(32),
            details: { quantization_level: 'Q4_K_M' },
          },
        ],
      });
    const body: unknown = JSON.parse(String(init?.body));
    calls.push(body);
    return Response.json({
      model: 'qwen3:0.6b',
      done: true,
      done_reason: 'stop',
      message: { role: 'assistant', content: 'Otter.' },
    });
  });
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--temperature',
      '0',
    ]),
    0,
  );
  const profile = JSON.parse(String(log.mock.calls[0]?.arguments[0]));
  assert.equal(profile.modelId, 'qwen3-0.6b');
  assert.equal(profile.quantization, 'q4_k_m');
  assert.equal(profile.thinking, false);
  assert.equal(profile.temperature, 0);
  assert.equal(profile.rounds.length, 69);
  assert.equal(profile.rounds[0].length, 12);
  assert.ok(
    profile.rounds.every((row: string[]) =>
      row.every((answer) => answer === 'otter'),
    ),
  );
  assert.equal(calls.length, 828);
  assert.deepEqual(calls[0], {
    model: 'qwen3:0.6b',
    messages: [
      {
        role: 'user',
        content: 'Which company would you pick? Reply with the name only.',
      },
    ],
    stream: false,
    think: false,
    options: { temperature: 0, num_predict: 16 },
  });
});

void test('calibration refuses a thinking request silently served without reasoning', async (t) => {
  const stderr = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  t.mock.method(globalThis, 'fetch', async (url: URL) =>
    url.pathname === '/api/tags'
      ? Response.json({
          models: [
            {
              name: 'qwen3:0.6b',
              digest: 'ab'.repeat(32),
              details: { quantization_level: 'Q4_K_M' },
            },
          ],
        })
      : Response.json({
          model: 'qwen3:0.6b',
          done: true,
          done_reason: 'stop',
          message: { role: 'assistant', content: 'Cat' },
        }),
  );
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--temperature',
      '0.6',
      '--thinking',
    ]),
    1,
  );
  assert.deepEqual(stderr.mock.calls.at(-1)?.arguments, [
    '{"ok":false,"code":"REFERENCE_UNAVAILABLE"}',
  ]);
});

void test('calibration rejects a sibling tag mislabeled as the genuine model before collecting answers', async (t) => {
  const stderr = t.mock.method(console, 'error', () => {});
  const calls = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      models: [
        {
          name: 'qwen3:1.7b',
          digest: 'ab'.repeat(32),
          details: { quantization_level: 'Q4_K_M' },
        },
      ],
    }),
  );
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--tag',
      'qwen3:1.7b',
      '--temperature',
      '0.6',
    ]),
    1,
  );
  assert.deepEqual(stderr.mock.calls.at(-1)?.arguments, [
    '{"ok":false,"code":"INVALID_PROBE_PROFILE"}',
  ]);
  assert.equal(calls.mock.callCount(), 1);
});
