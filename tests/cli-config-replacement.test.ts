import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runCli } from '@gyblos/node-app/cli';

import { BASE, offer } from './support/node-config-fixtures';

const OPENAI_ENGINE =
  '{ kind = "openai", url = "https://api.example.com/v1", upstream_model = "acme-chat-small-2026", context_tokens = 131072';

void test('config validate prints the keys that replace a removed engine key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gyblos-removed-key-'));
  try {
    const path = join(dir, 'gyblos.toml');
    await writeFile(
      path,
      BASE + offer({ engine: `${OPENAI_ENGINE}, disable_thinking = true }` }),
    );
    let stdout = '';
    let stderr = '';
    const code = await runCli(['config', 'validate', '--config', path], {
      env: {},
      cwd: dir,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    });
    assert.equal(code, 1);
    assert.match(
      stdout + stderr,
      /REMOVED_KEY[^\n]*offers\[0\]\.engine\.disable_thinking[^\n]*thinking = "enable_thinking" \(hosted\) or "chat_template" \(local\), and reasoning = \["off"\]/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
