import assert from 'node:assert/strict';
import fs, { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { renderChat } from '@gyblos/engine-ollama';
import {
  FREE_CONTEXT_TOKENS,
  GENERATION,
} from '@gyblos/engine-ollama/constants';
import { MODEL_VERIFIER, PROBE_SCREEN } from '@gyblos/model-verifier/constants';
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
    calls.push({ path: url.pathname, body });
    if (url.pathname === '/api/generate')
      return Response.json({
        model: 'qwen3:0.6b',
        done: true,
        done_reason: 'stop',
        response: 'Otter.',
      });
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
  const content = 'Which company would you pick? Reply with the name only.';
  assert.deepEqual(calls[0], {
    path: '/api/generate',
    body: {
      model: 'qwen3:0.6b',
      prompt: renderChat(content),
      raw: true,
      stream: false,
      options: {
        temperature: 0,
        seed: GENERATION.seed,
        num_ctx: FREE_CONTEXT_TOKENS,
        num_predict: 16,
      },
    },
  });
  calls.length = 0;
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--temperature',
      '0.6',
    ]),
    0,
  );
  assert.deepEqual(calls[0], {
    path: '/api/chat',
    body: {
      model: 'qwen3:0.6b',
      messages: [{ role: 'user', content }],
      stream: false,
      think: false,
      options: { temperature: 0.6, num_predict: 16 },
    },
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

void test('the operator guide gives the reference request budget and the held-out coverage requirement', async () => {
  const guide = (
    await readFile(
      new URL('../docs/model-verifier.md', import.meta.url),
      'utf8',
    )
  ).replace(/\s+/gu, ' ');
  const count = (PROBE_SCREEN.fitRounds + PROBE_SCREEN.calibrationRounds) * 12;
  assert.ok(guide.includes(`${count} generation requests`));
  assert.ok(
    guide.includes(
      `at least ${PROBE_SCREEN.minimumCalibration} complete calibration rounds`,
    ),
  );
});

void test('the local profile reader budget covers full multibyte answer categories returned by calibration', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const category = '鳥'.repeat(60);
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
          message: {
            role: 'assistant',
            content: category,
            thinking: 'synthetic',
          },
        }),
  );
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--thinking',
      '--temperature',
      '0',
    ]),
    0,
  );
  const json = String(log.mock.calls[0]?.arguments[0]);
  assert.ok(Buffer.byteLength(json) > 131_072);
  assert.ok(Buffer.byteLength(json) + 1 <= PROBE_SCREEN.profileBytes);
});

void test('profile and calibration diagnostics preserve primary codes without disclosing inputs', async (t) => {
  const capture: string[] = [];
  t.mock.method(console, 'error', (line: string) => {
    capture.push(line);
    if (line.includes('correlationId')) throw Error('sink failure');
  });
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('PRIVATE-CANARY');
  });
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--temperature',
      '0',
    ]),
    1,
  );
  assert.equal(
    await main([
      'screen',
      '--seller',
      'irrelevant',
      '--model',
      'qwen3-0.6b',
      '--profile',
      'PRIVATE-CANARY',
      '--profile',
      'missing',
    ]),
    1,
  );
  const lines = capture.map((line) => JSON.parse(line));
  assert.ok(
    lines.some(
      (item) =>
        item.phase === 'reference-sampling' &&
        item.code === 'REFERENCE_UNAVAILABLE',
    ),
  );
  assert.ok(
    lines.some(
      (item) =>
        item.phase === 'read-profiles' && item.code === 'INVALID_PROBE_PROFILE',
    ),
  );
  assert.deepEqual(
    lines.filter((item) => item.ok === false).map((item) => item.code),
    ['REFERENCE_UNAVAILABLE', 'INVALID_PROBE_PROFILE'],
  );
  assert.doesNotMatch(capture.join(' '), /PRIVATE-CANARY|sink failure/);
});

void test('untrusted Windows permissions reject a profile using both the parent and file ACLs', async () => {
  const directory = await mkdtemp(
    join(tmpdir(), 'gyblos-profile-permissions-'),
  );
  try {
    const path = join(directory, 'profile.json');
    await writeFile(path, '{}', { mode: 0o600 });
    const checked: string[][] = [];
    await assert.rejects(
      async () => {
        const module = await import('@gyblos/model-verifier/probes');
        await module.readProbeProfile(path, async (paths) => {
          checked.push([...paths]);
          return false;
        });
      },
      { code: 'INVALID_PROBE_PROFILE' },
    );
    assert.deepEqual(checked, [[directory, path]]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
void test('the verifier bounds ordinary JSON inputs before reading file contents', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-verifier-bounds-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, 'result.json');
  await writeFile(file, ' '.repeat(MODEL_VERIFIER.maxSellerFileBytes + 1));
  const calls = t.mock.method(fs, 'readFile');
  syncBuiltinESMExports();
  try {
    t.mock.method(console, 'error', () => {});
    assert.equal(await main(['check', file]), 1);
    assert.ok(!calls.mock.calls.some((call) => call.arguments[0] === file));
  } finally {
    calls.mock.restore();
    syncBuiltinESMExports();
  }
});

void test('panel enrollment freezes two questions after fitting every deployment and spends 188 generations per deployment', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-selective-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const spec = join(home, 'reference.json');
  const models = ['qwen3-0.6b', 'qwen3-1.7b'];
  await writeFile(
    spec,
    JSON.stringify(models.map((modelId) => ({ modelId, temperature: 0.6 }))),
    { mode: 0o600 },
  );
  const logs = t.mock.method(console, 'log', () => {});
  const calls: { model: string; prompt: string }[] = [];
  const prompts = new Set<string>();
  const tags = models.map((modelId, i) => ({
    name: modelId.replace('-', ':'),
    digest: (i ? 'b' : 'a').repeat(64),
    details: { quantization_level: 'Q4_K_M' },
  }));
  t.mock.method(globalThis, 'fetch', async (url: URL, init?: RequestInit) => {
    if (url.pathname === '/api/tags') return Response.json({ models: tags });
    const body = JSON.parse(String(init?.body));
    const prompt: string = body.messages[0].content;
    prompts.add(prompt);
    calls.push({ model: body.model, prompt });
    const content =
      [...prompts].indexOf(prompt) < 2
        ? body.model === tags[0]?.name
          ? 'cat'
          : 'dog'
        : 'oak';
    return Response.json({
      model: body.model,
      done: true,
      done_reason: 'stop',
      message: { role: 'assistant', content },
    });
  });
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      models[0]!,
      '--references',
      spec,
    ]),
    0,
  );
  const panel = JSON.parse(String(logs.mock.calls[0]?.arguments[0]));
  assert.deepEqual(panel.probes, [0, 1]);
  for (const { name } of tags) {
    assert.equal(
      calls.slice(0, 120).filter((c) => c.model === name).length,
      60,
    );
    assert.equal(calls.filter((c) => c.model === name).length, 188);
  }
  assert.equal(new Set(calls.slice(120).map((c) => c.prompt)).size, 2);
  const { parseProbePanel } = await import('@gyblos/model-verifier/probes');
  const profiles = parseProbePanel(panel, models[0]!);
  assert.equal(profiles[0]?.rounds.length, 69);
  assert.deepEqual(profiles[0]?.rounds[5]?.slice(0, 3), ['cat', 'cat', null]);
  assert.throws(() =>
    parseProbePanel({ ...panel, probes: [1, 0] }, models[0]!),
  );
  assert.throws(() => parseProbePanel(panel, models[1]!));
  panel.profiles[0].rounds[5].pop();
  assert.throws(() => parseProbePanel(panel, models[0]!));
});
