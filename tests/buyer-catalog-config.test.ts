import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';

import { selectionFixture } from './support/buyer-selection';

void test('a catalog buyer writes max_usdc as a quoted string that reads back as free, and an integer is refused', async (t) => {
  const free = await selectionFixture(true);
  t.after(free.wire.close);
  const config = {
    ...free.config,
    catalogModels: true,
    discovery: { baseUrl: 'https://index.example' },
  };
  const text = serializeBuyerConfigDocument(config);
  assert.match(text, /max_usdc = "0"/);
  const parsed = parseBuyerSelectionConfig(parseBuyerConfigToml(text));
  assert.equal(parsed.catalogModels, true);
  assert.equal(parsed.request.maxAtomic, '0');
  assert.throws(() =>
    parseBuyerConfigToml(text.replace('max_usdc = "0"', 'max_usdc = 0')),
  );
});

void test('the catalog docs quote max_usdc as a string in every place that shows it', async () => {
  const root = join(import.meta.dirname, '..');
  for (const path of [
    'docs/running-a-node.md',
    'apps/docs/content/docs/buyers/command-line.mdx',
    'apps/docs/content/docs/buyers/command-line.es.mdx',
  ]) {
    const text = await readFile(join(root, path), 'utf8');
    assert.doesNotMatch(text, /max_usdc = 0(?![\d.])/, path);
    assert.match(text, /max_usdc = "0"/, path);
  }
});
