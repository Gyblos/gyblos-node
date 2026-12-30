import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { MANAGED_POLICY } from '@gyblos/gateway/contract';
import { SELLER_LIMIT_CEILINGS } from '@gyblos/node/constants';

const read = (path: string) =>
  readFile(join(import.meta.dirname, '..', path), 'utf8');

const page = (slug: string, suffix: string) =>
  read('apps/docs/content/docs/' + slug + suffix + '.mdx');

void test('docs: managed native admission has a matched host capacity and a separate receipt lookup', async () => {
  const guide = await read('docs/gateway.md');
  for (const key of [
    'MANAGED_BUYERS',
    'GATEWAY_MANAGED_CAPACITY',
    '0008_gateway_byok_operation.sql',
    '128 recent approvals',
    'gyblos-managed-receipt: 1',
  ])
    assert.ok(guide.includes(key), key);
  assert.ok(guide.includes('1 to ' + MANAGED_POLICY.maxNativeParallel));
  assert.doesNotMatch(
    guide,
    /Native\s+calls run sequentially|capacity` must be one/,
  );
});

void test('docs: both languages distinguish provider deduplication, managed holds and private receipt lookup', async () => {
  for (const suffix of ['', '.es']) {
    const guide = await page('buyers/gateway', suffix);
    const byok = guide.split('[#byok]')[1]?.split('\n## ')[0] ?? '';
    assert.ok(byok.includes('Idempotency-Key'), suffix);
    for (const value of ['409', 'x-request-id', '30'])
      assert.ok(byok.includes(value), value);
    const privacy = await page('reference/data-and-privacy', suffix);
    assert.ok(privacy.includes('Idempotency-Key'), suffix);
    const local = await page('reference/local-buyer-api', suffix);
    for (const field of [
      'gyblos-managed-cached-input-per-mtok',
      'gyblos-managed-receipt: 1',
      'GET /v1/gyblos/managed-chat',
      'x-request-id',
    ])
      assert.ok(local.includes(field), field);
  }
});

void test('docs: both languages separate global slots, model capacity and final payment for provisional Qwen3.6 text', async () => {
  for (const suffix of ['', '.es']) {
    for (const slug of ['sellers/vllm', 'sellers/requests-at-once']) {
      const text = await page(slug, suffix);
      for (const limit of [
        SELLER_LIMIT_CEILINGS.maxConcurrentRequests,
        SELLER_LIMIT_CEILINGS.maxSessions,
      ])
        assert.ok(
          text.split(/\D+/u).includes(String(limit)),
          slug + suffix + limit,
        );
    }
    for (const slug of ['sellers/vllm', 'sellers/get-paid']) {
      const text = await page(slug, suffix);
      assert.ok(/Qwen3\.6[^.]{0,190}provisional/iu.test(text), slug + suffix);
    }
  }
});
