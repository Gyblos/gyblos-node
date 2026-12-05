import assert from 'node:assert/strict';
import fs, { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { main } from '@gyblos/model-verifier/main';
import { restrictTree } from '@gyblos/runtime/windows-acl';

void test('panel enrollment freezes two questions after fitting every deployment and spends 188 generations per deployment', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-selective-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  if (process.platform === 'win32') await restrictTree(home);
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

void test('enrollment refuses a shared reference configuration before contacting its origins', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-reference-config-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, 'references.json');
  await writeFile(
    file,
    JSON.stringify(
      ['qwen3-0.6b', 'qwen3-1.7b'].map((modelId) => ({
        modelId,
        temperature: 0,
      })),
    ),
    { mode: 0o600 },
  );
  await fs.link(file, join(home, 'other-link'));
  t.mock.method(console, 'error', () => {});
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ models: [] }),
  );
  assert.equal(
    await main([
      'calibrate-probes',
      '--model',
      'qwen3-0.6b',
      '--references',
      file,
    ]),
    1,
  );
  assert.equal(requests.mock.callCount(), 0);
});
