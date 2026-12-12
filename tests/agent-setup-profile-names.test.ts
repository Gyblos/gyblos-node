import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  AGENT_TOOLS,
  CODEX_MARKS,
  codexProfileText,
  profileNames,
  type AgentEndpoint,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';

const ENDPOINT: AgentEndpoint = {
  origin: 'http://127.0.0.1:4031',
  models: [
    { id: 'qwen3-0.6b', maxOutputTokens: 100 },
    { id: 'gpt-oss-20b', maxOutputTokens: 2000, contextTokens: 131072 },
  ],
};

void test('a default profile from an earlier release, gyblos.config.toml, is removed when unedited', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-agent-default-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const codexHome = join(home, '.codex');
  await mkdir(codexHome, { recursive: true });
  const earlier = join(codexHome, 'gyblos.config.toml');
  await writeFile(
    earlier,
    codexProfileText(
      [
        CODEX_MARKS.profile,
        'model_provider = "gyblos"',
        'model = "qwen3-0.6b"',
        'web_search = "disabled"',
        '',
      ].join('\n'),
    ),
  );
  const result = await writeAgentFile(AGENT_TOOLS.CODEX, ENDPOINT, home);
  assert.ok(result.removed?.includes(earlier));
  await assert.rejects(stat(earlier), /ENOENT/);
});

void test('Codex profile names depend on each model id, never on the order the models are listed in', () => {
  const models = [
    { id: 'qwen/qwen3:8b', maxOutputTokens: 10 },
    { id: 'qwen/qwen3-8b', maxOutputTokens: 10 },
    { id: 'Qwen3', maxOutputTokens: 10 },
    { id: 'qwen3', maxOutputTokens: 10 },
    { id: 'gpt-oss-20b', maxOutputTokens: 10 },
  ];
  const forward = profileNames(models);
  const backward = profileNames([...models].reverse()).reverse();
  assert.deepEqual(forward, backward);
  assert.equal(forward[4], 'gyblos-gpt-oss-20b');
});
