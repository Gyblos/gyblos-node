import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { carriedContext } from '@gyblos/buyer/input-size';
import {
  AGENT_TOOLS,
  piProvider,
  type AgentEndpoint,
} from '@gyblos/node/agent-setup';
import { agentText } from '@gyblos/node/agent-setup-host';

const ROOT = join(import.meta.dirname, '..');
const SKILL = join(ROOT, 'apps/docs/public/skill.md');
const SKILL_URL = 'https://docs.gyblos.com/skill.md';
const PRIVATE_FILE_MODE = 0o600;
const MODE_BITS = 0o777;
const OPERATOR_TOKEN = /api-token/;
const KEY_LABELS = [
  'Where will you use it?',
  'Spending limit',
  'Free only',
  'Create API key',
] as const;
const GUIDES = [
  ['opencode', AGENT_TOOLS.OPENCODE, 'Connect OpenCode', 'json'],
  ['claude-code', AGENT_TOOLS.CLAUDE_CODE, 'Connect Claude Code', 'sh'],
  ['codex', AGENT_TOOLS.CODEX, 'Connect Codex', 'toml'],
  ['pi', AGENT_TOOLS.PI, 'Connect Pi', 'json'],
] as const;
const ENDPOINT: AgentEndpoint = {
  origin: 'http://127.0.0.1:4031',
  tokenEnv: 'GYBLOS_API_KEY',
  models: [
    { id: 'qwen3.6-35b-a3b', contextTokens: 52_428, maxOutputTokens: 4096 },
  ],
};

const blocks = (text: string, language: string) =>
  [
    ...text.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g')),
  ].map(([, block]) => block!.trim());

void test('docs: each coding agent guide shows the button, command and configuration the code uses', async () => {
  const keyMaker = await readFile(
    join(ROOT, 'apps/desktop/src/ui/KeyMaker.tsx'),
    'utf8',
  );
  for (const [slug, tool, button, language] of GUIDES) {
    for (const suffix of ['', '.es']) {
      const name = `${slug}${suffix}.mdx`;
      const text = await readFile(
        join(ROOT, 'apps/docs/content/docs/buyers', name),
        'utf8',
      );
      assert.ok(text.includes(`**${button}**`), `${name}: app button`);
      const write = tool === AGENT_TOOLS.CLAUDE_CODE ? '' : ' --write';
      assert.ok(
        text.includes(
          `gyblos buyer agent ${tool}${write} --token-env GYBLOS_API_KEY\n`,
        ),
        `${name}: terminal command`,
      );
      assert.ok(text.includes(SKILL_URL), `${name}: skill`);
      for (const label of KEY_LABELS) {
        assert.ok(keyMaker.includes(label), `KeyMaker.tsx: ${label}`);
        assert.ok(text.includes(`**${label}**`), `${name}: ${label}`);
      }
      assert.doesNotMatch(text, OPERATOR_TOKEN, `${name}: operator token`);
      const expected = agentText(tool, ENDPOINT);
      const shown = blocks(text, language);
      assert.ok(
        language === 'json'
          ? shown.some((block) => {
              try {
                assert.deepEqual(JSON.parse(block), JSON.parse(expected));
                return true;
              } catch {
                return false;
              }
            })
          : shown.includes(expected.trim()),
        `${name}: configuration`,
      );
    }
  }
});

void test('docs: the command line guide connects tools with a limited key, never the operator token', async () => {
  for (const name of ['command-line.mdx', 'command-line.es.mdx']) {
    const text = await readFile(
      join(ROOT, 'apps/docs/content/docs/buyers', name),
      'utf8',
    );
    for (const block of [...blocks(text, 'sh'), ...blocks(text, 'powershell')])
      assert.doesNotMatch(block, /api-token/, name);
    const connect = /\[#connect\]\n([\s\S]*?)\n## /.exec(text)?.[1] ?? '';
    assert.match(connect, /gyblos buyer keys create codex\n/, name);
    assert.match(connect, /`gyblos buyer start`/, name);
    assert.match(connect, /\(#max\)/, name);
    assert.doesNotMatch(connect, /api-token/, name);
  }
});

void test('docs: the setup skill names every connected tool and keeps the person in charge of secrets and spending', async () => {
  const text = await readFile(SKILL, 'utf8');
  assert.match(text, /^---\nname: gyblos-setup\ndescription: .+\n---\n/);
  for (const tool of Object.values(AGENT_TOOLS))
    assert.ok(text.includes(`\`${tool}\``), tool);
  assert.match(text, /Never read, .*`~\/\.gyblos`/);
  assert.match(text, /Never print an API key/);
  assert.match(text, /can read/);
  assert.match(text, /BUYER_INIT_EXISTS/);
  assert.doesNotMatch(text, OPERATOR_TOKEN);
  for (const block of blocks(text, 'sh'))
    assert.doesNotMatch(
      block,
      /api-token|buyer (?:max|auto|withdraw|login|start)\b/,
    );
});

void test(
  'docs: the setup skill saves a new key in a private file without printing it',
  { skip: process.platform === 'win32' },
  async () => {
    const block = blocks(await readFile(SKILL, 'utf8'), 'sh').find((entry) =>
      entry.includes('buyer keys create'),
    );
    const script = /node -e '([\s\S]+?)' /.exec(block ?? '')?.[1];
    assert.ok(script, 'no key script');
    const directory = await mkdtemp(join(tmpdir(), 'gyblos-skill-'));
    const save = (path: string, reply: unknown) =>
      spawnSync(process.execPath, ['-e', script, path], {
        input: typeof reply === 'string' ? reply : JSON.stringify(reply),
        encoding: 'utf8',
      });
    try {
      const path = join(directory, 'key');
      const secret = 'gyb_synthetic-canary';
      const saved = save(path, { ok: true, data: { id: 'key-1', secret } });
      assert.equal(saved.status, 0, saved.stderr);
      assert.doesNotMatch(saved.stdout + saved.stderr, /canary/);
      assert.equal(await readFile(path, 'utf8'), secret);
      assert.equal((await stat(path)).mode & MODE_BITS, PRIVATE_FILE_MODE);

      const mixed = save(join(directory, 'mixed'), `notice ${secret}`);
      assert.equal(mixed.status, 1);
      assert.doesNotMatch(mixed.stdout + mixed.stderr, /canary/);

      const failed = save(join(directory, 'absent'), {
        ok: false,
        message: 'No operator token found.',
      });
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /No operator token found/);
      await assert.rejects(stat(join(directory, 'absent')), { code: 'ENOENT' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

const MANUAL_GUIDES = [
  ['openclaw', 'gyblos buyer keys create openclaw\n', '"maxRetries": 0'],
  [
    'hermes',
    'gyblos buyer keys create hermes --limit 5\n',
    'hermes config set agent.api_max_retries 1\n',
  ],
] as const;
const HERMES_MINIMUM_CONTEXT = 64_000;

void test('docs: the OpenClaw and Hermes guides use a limited key and the same commands in both languages', async () => {
  const labels = await readFile(
    join(ROOT, 'apps/desktop/src/ui/AgentTools.tsx'),
    'utf8',
  );
  assert.ok(labels.includes("other: 'Other tools'"));
  for (const [slug, createKey, noRetries] of MANUAL_GUIDES) {
    const [english, spanish] = await Promise.all(
      ['', '.es'].map((suffix) =>
        readFile(
          join(ROOT, `apps/docs/content/docs/buyers/${slug}${suffix}.mdx`),
          'utf8',
        ),
      ),
    );
    assert.ok(english && spanish, slug);
    for (const language of ['sh', 'yaml'])
      assert.deepEqual(blocks(spanish, language), blocks(english, language));
    for (const text of [english, spanish]) {
      assert.ok(text.includes(createKey), `${slug}: key`);
      assert.ok(text.includes(noRetries), `${slug}: retries`);
      assert.doesNotMatch(text, /8192/, `${slug}: context fallback`);
      assert.ok(text.includes('**Other tools**'), `${slug}: app label`);
      assert.ok(text.includes(ENDPOINT.origin), `${slug}: address`);
      assert.doesNotMatch(text, OPERATOR_TOKEN, `${slug}: operator token`);
    }
  }
});

void test('docs: the OpenClaw provider has the limits and options that Gyblos writes for Pi', async () => {
  const text = await readFile(
    join(ROOT, 'apps/docs/content/docs/buyers/openclaw.mdx'),
    'utf8',
  );
  const shown = /--strict-json '([\s\S]+?)'/.exec(text)?.[1];
  assert.ok(shown, 'no provider');
  const [model] = piProvider(ENDPOINT).models;
  const { thinkingLevelMap: _, ...expected } = model!;
  assert.deepEqual(JSON.parse(shown), {
    baseUrl: `${ENDPOINT.origin}/v1`,
    api: 'openai-completions',
    apiKey: '${GYBLOS_API_KEY}',
    models: [expected],
  });
});

void test('docs: a model that a free seller offers stays below the context Hermes needs, as its guide says', async () => {
  const contextTokens = 1_000_000;
  const free = carriedContext({ contextTokens, paidOnly: false });
  assert.ok(free < HERMES_MINIMUM_CONTEXT);
  assert.ok(
    carriedContext({ contextTokens, paidOnly: true }) >= HERMES_MINIMUM_CONTEXT,
  );
  for (const [name, locale] of [
    ['hermes.mdx', 'en'],
    ['hermes.es.mdx', 'de'],
  ] as const) {
    const text = await readFile(
      join(ROOT, 'apps/docs/content/docs/buyers', name),
      'utf8',
    );
    for (const size of [free, HERMES_MINIMUM_CONTEXT])
      assert.ok(text.includes(size.toLocaleString(locale)), name);
  }
});
