import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { BASE, FAKE_SECRET, offer } from './support/node-config-fixtures';

const page = (path: string, suffix: string) =>
  readFile(
    join(
      import.meta.dirname,
      '../apps/docs/content/docs',
      path + suffix + '.mdx',
    ),
    'utf8',
  );

void test('docs: both languages apply the cost example to the listed rates and protect writes', async () => {
  for (const suffix of ['', '.es']) {
    const guide = await page('sellers/get-paid', suffix);
    const pricing = guide.match(/```toml\n(\[offers\.price\][^`]+)```/u)?.[1];
    const cost = guide.match(/```toml\n(\[offers\.cost\][^`]+)```/u)?.[1];
    assert.ok(pricing && cost, 'expected both price and cost examples');
    const source =
      BASE +
      offer({
        model: 'example-model',
        engine:
          '{ kind = "anthropic", url = "https://api.anthropic.com", api_key_env = "PROVIDER_KEY", context_tokens = 8192, prompt_cache = true }',
        pricing: 'custom = true\n' + pricing,
        extra: cost,
      });
    const parsed = parseNodeConfig(source);
    assert.ok(parsed.ok, suffix);
    const model = sellerSettings(
      parsed.config,
      { PROVIDER_KEY: FAKE_SECRET },
      { paidSelling: true },
    ).offers[0]?.offer;
    assert.ok(model?.kind === OFFER_PRICING_KINDS.PAID);
    assert.deepEqual(model.prices, {
      inputAtomicPerMtok: '62500',
      cachedInputAtomicPerMtok: '10000',
      outputAtomicPerMtok: '200000',
    });
    assert.ok(!('cost' in model));
    assert.ok(guide.includes('0.0625'));
    const missingWrite = source.replace(/^cache_write_per_mtok.*$/m, '');
    assert.equal(parseNodeConfig(missingWrite).ok, false);
  }
});

void test('docs: provider cache controls and local estimate fields are explained in both languages', async () => {
  for (const suffix of ['', '.es']) {
    const cache = await page('sellers/requests-at-once', suffix);
    for (const key of [
      'prompt_cache',
      'prompt_cache_key',
      'cache_control',
      'stream_options = false',
    ])
      assert.ok(cache.includes(key), key);
    const privacy = await page('reference/data-and-privacy', suffix);
    assert.ok(privacy.includes('offer-earnings.json'));
    assert.ok(privacy.includes('prompt_cache_key'));
    const cli = await page('reference/cli', suffix);
    assert.ok(cli.includes('estimatedEarnings'));
    assert.ok(cli.includes('marginBps'));
    const config = await page('reference/configuration', suffix);
    assert.ok(config.includes('target_margin_bps'));
    assert.ok(config.includes('cache_write_per_mtok'));
  }
});
