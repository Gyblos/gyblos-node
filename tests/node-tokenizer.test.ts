// `pnpm node:tokenizer` is the product command that prepares the pinned recount tokenizer for any role:
// it writes only verified artifacts, refuses a substituted file and needs no role, engine or RPC.
// Synthetic public artifacts in a disposable checkout; no real download.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { main } from '@gyblos/node-app/tokenizer';

import { artifactLayout, preparation } from './support/tokenizer-preparation';

void test('node:tokenizer prepares the pinned tokenizer without a role or engine', async () => {
  const { directory, result, artifacts } = await preparation(
    false,
    false,
    undefined,
    false,
    [],
    'node',
  );
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Pinned tokenizer verified/);
    for (const [name, path] of Object.entries(artifactLayout().tokenizerFiles))
      assert.equal(
        await readFile(join(directory, path), 'utf8'),
        artifacts[name as keyof typeof artifacts],
      );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('node:tokenizer refuses a substituted tokenizer and writes nothing', async () => {
  const { directory, result } = await preparation(
    'tokenizer',
    false,
    undefined,
    false,
    [],
    'node',
  );
  try {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /hash mismatch/);
    await assert.rejects(
      readFile(join(directory, artifactLayout().tokenizerFiles.tokenizer)),
      { code: 'ENOENT' },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('a tokenizer download that breaks halfway is one line, not a stack trace', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tokenizer-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.error(new TypeError('terminated')),
        }),
      ),
  );
  let stderr = '';
  try {
    const code = await main([], undefined, undefined, (text) => {
      stderr += text;
    });
    assert.equal(code, 1);
    assert.equal(
      stderr,
      'gyblos tokenizer: TOKENIZER_DOWNLOAD_FAILED: the pinned tokenizer could not be downloaded; check the connection and run it again\n',
    );
  } finally {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
