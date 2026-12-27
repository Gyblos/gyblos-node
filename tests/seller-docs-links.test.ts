import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCli } from '@gyblos/node-app/cli';
import { codeHint } from '@gyblos/node-app/cli-hints';
import { redactText } from '@gyblos/node-app/cli-result';
import {
  BUYER_CHANNEL_CLOSE_DOCS,
  GYBLOS_TELEGRAM,
  SELLER_DOCS,
} from '@gyblos/node-app/constants';
import { DOCTOR_CODES, NODE_ERROR_CODES } from '@gyblos/node/constants';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { RELAY_CONFIGURATION_CODES } from '@gyblos/transport-iroh/constants';

const REPOSITORY_FILE = /\b(?:docs|examples)\/[a-z-]+\.(?:md|toml)/;
const PUBLIC_PAGE =
  /https:\/\/docs\.gyblos\.com\/en\/([a-z/-]+)(?:#([a-z-]+))?/g;
const PATH_HIDDEN = '<path hidden>';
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
  for (const code of [
    ...Object.values(DOCTOR_CODES),
    ...Object.values(NODE_ERROR_CODES),
    ...Object.values(ENGINE_ERROR_CODES),
    ...Object.values(RELAY_CONFIGURATION_CODES),
  ])
    if (code !== NODE_ERROR_CODES.LEGACY_LOCAL_LAYOUT)
      await assertReadable(codeHint(code));
  assert.ok(
    codeHint(DOCTOR_CODES.SEQUENCE_LOCK_PRESENT).includes(
      'https://docs.gyblos.com/en/help/troubleshooting#leftover-sequence-lock',
    ),
  );
  for (const code of [
    NODE_ERROR_CODES.SELLER_SETTING_UNSUPPORTED,
    NODE_ERROR_CODES.SELLER_OFFER_MODEL_UNSUPPORTED,
  ])
    assert.equal(
      codeHint(code),
      'see https://docs.gyblos.com/en/help/troubleshooting#configuration-rejected',
    );
});

void test('a JSON document keeps the address of our own pages whole and hides the path of any other', () => {
  for (const page of [
    ...Object.values(SELLER_DOCS),
    BUYER_CHANNEL_CLOSE_DOCS,
    GYBLOS_TELEGRAM,
  ]) {
    assert.equal(redactText(`see (${page}).`), `see (${page}).`);
    for (const other of [
      `${page}?key=secret`,
      `${page}/secret`,
      `${page}secret`,
      page.replace('https://', 'https://user:secret@'),
      page.replace('https:', 'http:'),
    ])
      assert.ok(redactText(other).endsWith(PATH_HIDDEN), other);
  }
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
    for (const format of [[], ['--json']]) {
      const refused = await init(
        ...offer,
        '--url',
        'http://engine.example.com/v1',
        '--context-tokens',
        '8192',
        '--api-key-env',
        'none',
        ...format,
      );
      assert.equal(refused.code, 1, refused.output);
      assert.equal(await assertReadable(refused.output), 1, refused.output);
    }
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
    assert.ok(written.output.includes(SELLER_DOCS.API_KEY));
    assert.ok(written.output.includes('ACME_KEY=<your API key> in seller.env'));
    assert.equal(
      await assertReadable(await readFile(join(root, 'config.toml'), 'utf8')),
      1,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
