// Checks local visual labels without claiming model or provider verification.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { chatModelFamily, modelMarkUrl } from '@gyblos/desktop/model-mark';
import { MODELS } from '@gyblos/desktop/ui-constants';
import { MODEL_IDS, type CatalogModelId } from '@gyblos/protocol/constants';
import { MODEL_FAMILIES } from '@gyblos/protocol/model-family';

const DESKTOP = new URL(
  '../apps/desktop/public/assets/models/',
  import.meta.url,
);
const EXPLORER = new URL('../apps/explorer/public/models/', import.meta.url);

void test('chat models take the Explorer lab mark from their catalog id, model id or name', () => {
  const mark = (id: string, name = id, catalogId?: CatalogModelId) =>
    chatModelFamily({ id, name, ...(catalogId && { catalogId }) });
  assert.equal(mark('qwen3:0.6b'), 'qwen');
  assert.equal(mark('openai/gpt-oss:20b'), 'openai');
  assert.equal(mark('auto/qwen3-0.6b', 'qwen3-0.6b'), 'qwen');
  assert.equal(mark('offer-id', 'claude-3.5-sonnet'), 'claude');
  assert.equal(mark('offer-id', 'gemini-2.5-pro'), 'google');
  assert.equal(mark('offer-id', 'mistral-large'), 'mistral');
  assert.equal(mark('oss', 'gpt-oss 120B', MODEL_IDS.GPT_OSS_120B), 'openai');
  assert.equal(mark('offer-id', 'nemotron-nano'), 'nvidia');
  assert.equal(mark('unknown'), null);
  assert.equal(mark('gpt-neox'), null);
  assert.equal(mark('gpt-j-6b'), null);
  for (const openai of ['gpt-4o', 'gpt-3.5-turbo', 'gpt2', 'o1', 'o3-mini'])
    assert.equal(mark(openai), 'openai', openai);
  assert.equal(mark('o3x'), null);
  assert.equal(modelMarkUrl('qwen'), './assets/models/qwen.svg');
  for (const model of MODELS) assert.notEqual(chatModelFamily(model), null);
});

void test('the desktop ships exactly the Explorer marks with their license and hashes', async () => {
  const files = (await readdir(DESKTOP)).sort();
  assert.deepEqual(
    files,
    [
      'LICENSE',
      'lobe-icons-LICENSE.txt',
      'sources.json',
      ...MODEL_FAMILIES.map((family) => family + '.svg'),
    ].sort(),
  );
  for (const name of [...MODEL_FAMILIES.map((f) => f + '.svg'), 'LICENSE'])
    assert.deepEqual(
      await readFile(new URL(name, DESKTOP)),
      await readFile(new URL(name, EXPLORER)),
      name,
    );
  const sources: { assets: { file: string; sha256: string; bytes: number }[] } =
    JSON.parse(await readFile(new URL('sources.json', DESKTOP), 'utf8'));
  assert.deepEqual(
    sources.assets.map((asset) => asset.file).sort(),
    MODEL_FAMILIES.map((family) => family + '.svg').sort(),
  );
  for (const asset of sources.assets) {
    const bytes = await readFile(new URL(asset.file, DESKTOP));
    assert.equal(asset.bytes, bytes.length, asset.file);
    assert.equal(
      asset.sha256,
      createHash('sha256').update(bytes).digest('hex'),
      asset.file,
    );
  }
});

void test('catalog automatic routing requires a usable listing under the current policy', async () => {
  const { automaticOffersAvailable } =
    await import('@gyblos/desktop/announced-models');
  const name = 'qwen3-0.6b';
  assert.equal(
    automaticOffersAvailable(name, [{ name, free: false }], false),
    false,
  );
  assert.equal(
    automaticOffersAvailable(name, [{ name, free: true }], false),
    true,
  );
  assert.equal(
    automaticOffersAvailable(name, [{ name, free: false }], true),
    true,
  );
  assert.equal(
    automaticOffersAvailable(name, [{ name: 'elsewhere', free: true }], true),
    false,
  );
});
