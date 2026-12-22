import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCli } from '@gyblos/node-app/cli';
import { codeHint } from '@gyblos/node-app/cli-hints';
import { DOCTOR_CODES, NODE_ERROR_CODES } from '@gyblos/node/constants';

const REPOSITORY_FILE = /\b(?:docs|examples)\/[a-z-]+\.(?:md|toml)/;
const PUBLIC_PAGE =
  /https:\/\/docs\.gyblos\.com\/en\/([a-z/-]+)(?:#([a-z-]+))?/g;
const CONTENT = new URL('../apps/docs/content/docs/', import.meta.url);

async function assertReadable(text: string) {
  assert.doesNotMatch(text, REPOSITORY_FILE);
  const links = [...text.matchAll(PUBLIC_PAGE)];
  for (const [link, page, section] of links) {
    const content = await readFile(new URL(`${page}.mdx`, CONTENT), 'utf8');
    if (section) assert.ok(content.includes(`[#${section}]`), link);
  }
  return links.length;
}

void test('seller hints send a person to public pages that exist, never to repository files', async () => {
  let links = 0;
  for (const code of [
    ...Object.values(DOCTOR_CODES),
    ...Object.values(NODE_ERROR_CODES),
  ])
    if (code !== NODE_ERROR_CODES.LEGACY_LOCAL_LAYOUT)
      links += await assertReadable(codeHint(code));
  assert.ok(links > 1);
});

void test('seller init sends a person to public pages that exist, in its file, its next steps and its refusals', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyb-init-links-'));
  const init = async (...args: string[]) => {
    let output = '';
    const write = (text: string) => {
      output += text;
    };
    const code = await runCli(['seller', 'init', ...args], {
      env: { GYBLOS_HOME: join(root, 'home') },
      cwd: root,
      stdout: write,
      stderr: write,
    });
    return { code, output };
  };
  const offer = ['--engine', 'openai', '--model', 'acme/chat'];
  try {
    const refused = await init(
      ...offer,
      '--url',
      'http://engine.example.com/v1',
      '--context-tokens',
      '8192',
      '--api-key-env',
      'none',
    );
    assert.equal(refused.code, 1, refused.output);
    assert.equal(await assertReadable(refused.output), 1);
    const written = await init(
      ...offer,
      '--url',
      'https://engine.example.com/v1',
      '--context-tokens',
      '8192',
      '--api-key-env',
      'ACME_KEY',
    );
    assert.equal(written.code, 0, written.output);
    assert.equal(await assertReadable(written.output), 1);
    assert.equal(
      await assertReadable(await readFile(join(root, 'config.toml'), 'utf8')),
      1,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
