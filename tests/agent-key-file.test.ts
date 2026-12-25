import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import {
  agentKeyCommand,
  agentKeyShell,
  AgentSetupError,
  claudeCodeEnvironment,
  claudeCodeSettings,
  codexBlock,
  mergedCodexConfig,
  opencodeProvider,
  piProvider,
} from '@gyblos/node/agent-setup';

import { runShellLine } from './support/shell-line';

const run = promisify(execFile);
const origin = 'http://127.0.0.1:4031';
const models = [
  { id: 'synthetic-root', maxOutputTokens: 32, contextTokens: 4096 },
  { id: 'synthetic-other', maxOutputTokens: 64, contextTokens: 8192 },
];
const posix = { path: '/home/someone/Gyblos App/agent-keys/opencode-1.key' };
const windows = {
  path: 'C:\\Users\\someone\\AppData\\Roaming\\Gyblos\\agent-keys\\pi-1.key',
  powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
};
const endpoint = (keyFile: typeof posix | typeof windows) => ({
  origin,
  models,
  keyFile,
});

void test('OpenCode reads the key with a file reference, with forward slashes on Windows', () => {
  assert.equal(
    opencodeProvider(endpoint(posix)).options.apiKey,
    `{file:${posix.path}}`,
  );
  assert.equal(
    opencodeProvider(endpoint(windows)).options.apiKey,
    '{file:C:/Users/someone/AppData/Roaming/Gyblos/agent-keys/pi-1.key}',
  );
});

void test('pi runs a command that prints the key file', () => {
  assert.equal(piProvider(endpoint(posix)).apiKey, `!/bin/cat '${posix.path}'`);
  assert.equal(
    piProvider(endpoint(windows)).apiKey,
    `!"${windows.powershell}" -NoProfile -NonInteractive -Command "Get-Content -Raw -LiteralPath '${windows.path}'"`,
  );
});

void test('Codex reads the key with an auth command and no environment or OpenAI auth', () => {
  for (const keyFile of [posix, windows]) {
    const block = codexBlock(endpoint(keyFile));
    const { command, args } = agentKeyCommand(keyFile);
    assert.ok(
      block.endsWith(
        [
          '[model_providers.gyblos.auth]',
          `command = ${JSON.stringify(command)}`,
          `args = [${args.map((arg) => JSON.stringify(arg)).join(', ')}]`,
          '# <<< gyblos',
        ].join('\n'),
      ),
    );
    assert.doesNotMatch(
      block,
      /env_key|experimental_bearer_token|requires_openai_auth/,
    );
    assert.match(block, /wire_api = "responses"/);
  }
  assert.deepEqual(agentKeyCommand(posix), {
    command: '/bin/cat',
    args: [posix.path],
  });
});

void test('a Codex block written with an environment reference is replaced by the key file block', () => {
  const before = mergedCodexConfig(
    { origin, models, tokenEnv: 'GYBLOS_API_KEY' },
    'model = "personal"\n',
  );
  const after = mergedCodexConfig(endpoint(posix), before);
  assert.match(after, /^model = "personal"/);
  assert.doesNotMatch(after, /env_key|GYBLOS_API_KEY|requires_openai_auth/);
  assert.match(after, /\[model_providers\.gyblos\.auth\]/);
  assert.equal(mergedCodexConfig(endpoint(posix), after), after);
});

void test('Claude Code settings point at the endpoint and read the key with a helper', () => {
  const settings: unknown = JSON.parse(claudeCodeSettings(endpoint(posix)));
  assert.deepEqual(settings, {
    apiKeyHelper: `/bin/cat '${posix.path}'`,
    env: {
      ANTHROPIC_BASE_URL: origin,
      ANTHROPIC_MODEL: 'synthetic-root',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'synthetic-root',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'synthetic-root',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'synthetic-root',
      ANTHROPIC_CUSTOM_MODEL_OPTION: 'synthetic-other',
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '4096',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32',
      CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1',
    },
  });
  assert.equal(
    JSON.parse(claudeCodeSettings(endpoint(windows))).apiKeyHelper,
    agentKeyShell(windows),
  );
  assert.throws(
    () => claudeCodeSettings({ origin, models, tokenEnv: 'GYBLOS_API_KEY' }),
    AgentSetupError,
  );
  assert.match(
    claudeCodeEnvironment({ origin, models, tokenEnv: 'GYBLOS_API_KEY' }),
    /^export ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:4031\nunset ANTHROPIC_API_KEY CLAUDE_CODE_DISABLE_THINKING\nexport ANTHROPIC_AUTH_TOKEN="\$GYBLOS_API_KEY"\nexport ANTHROPIC_MODEL=synthetic-root\n/,
  );
});

void test('a key file path that a shell or a file reference could misread is refused', () => {
  for (const path of [
    'relative/key',
    "/home/o'brien/key",
    '/home/a"b/key',
    '/home/$USER/key',
    '/home/a`b`/key',
    'C:\\Users\\%USERNAME%\\key',
    '/home/a!b/key',
    '/home/a}b/key',
    '/home/a\nb/key',
    'C:\\Users\\O\u2019Brien\\key',
    'C:\\Users\\a\u2018b\\key',
    '/home/a\u0085b/key',
    '/home/a\u2028b/key',
    '/home/a\u2029b/key',
  ])
    assert.throws(
      () => opencodeProvider(endpoint({ path })),
      AgentSetupError,
      path,
    );
  assert.throws(
    () => piProvider({ ...endpoint(posix), tokenEnv: 'GYBLOS_API_KEY' }),
    AgentSetupError,
  );
  assert.throws(
    () =>
      piProvider(endpoint({ path: posix.path, powershell: 'powershell.exe' })),
    AgentSetupError,
  );
});

void test('the key commands print exactly the key file on this platform', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyb-key-command-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = {
    path: join(directory, 'with space', 'codex-1.key'),
    ...(process.platform === 'win32'
      ? {
          powershell: join(
            process.env.SystemRoot ?? 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe',
          ),
        }
      : {}),
  };
  await mkdir(join(directory, 'with space'));
  const secret = 'gyb_' + 'A'.repeat(43);
  await writeFile(keyFile.path, secret, { mode: 0o600 });
  const { command, args } = agentKeyCommand(keyFile);
  assert.equal((await run(command, args)).stdout.trim(), secret);
  assert.equal((await runShellLine(agentKeyShell(keyFile))).trim(), secret);
});
