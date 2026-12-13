import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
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

void test('a paying buyer may enable catalog_models: a paid max with discovery and no models parses', async (t) => {
  const paid = await selectionFixture(false);
  t.after(paid.wire.close);
  const config = {
    ...paid.config,
    catalogModels: true,
    discovery: { baseUrl: 'https://index.example' },
  };
  assert.notEqual(config.request.maxAtomic, '0');
  const parsed = parseBuyerSelectionConfig(
    parseBuyerConfigToml(serializeBuyerConfigDocument(config)),
  );
  assert.equal(parsed.catalogModels, true);
  assert.equal(parsed.request.maxAtomic, config.request.maxAtomic);
});

void test('a paying catalog buyer without a payment session does not parse', async (t) => {
  const paid = await selectionFixture(false);
  t.after(paid.wire.close);
  const { session: _session, ...withoutSession } = paid.config;
  const config = {
    ...withoutSession,
    catalogModels: true,
    discovery: { baseUrl: 'https://index.example' },
  };
  assert.throws(
    () =>
      parseBuyerSelectionConfig(
        parseBuyerConfigToml(serializeBuyerConfigDocument(config)),
      ),
    { code: BUYER_SELECTION_CODES.SESSION_REQUIRED },
  );
});

void test('every doc quotes max_usdc as a string', async () => {
  const root = join(import.meta.dirname, '..');
  const docs = [
    ...globSync('docs/**/*.md', { cwd: root }),
    ...globSync('apps/docs/content/**/*.mdx', { cwd: root }),
  ];
  for (const path of docs) {
    const text = await readFile(join(root, path), 'utf8');
    assert.doesNotMatch(text, /max_usdc\s*=\s*[^\s"]/, path);
  }
});
