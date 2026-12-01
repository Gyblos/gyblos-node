import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchJson } from '@gyblos/explorer/fetch-json';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function serve(body: string) {
  globalThis.fetch = (async () =>
    new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
}

void test('a response beyond the discovery read byte cap is rejected before parsing', async () => {
  const oversized = `[${'0,'.repeat(600_000)}0]`;
  serve(oversized);
  await assert.rejects(fetchJson('https://up.test/x', 'test'));
});

void test('a response within the byte cap parses normally', async () => {
  serve('{"a":1}');
  assert.deepEqual(await fetchJson('https://up.test/x', 'test'), { a: 1 });
});

void test('a timestamp beyond the valid Date range is rejected at the boundary', async () => {
  const { timestamp } = await import('@gyblos/explorer/validate');
  assert.throws(() => timestamp(9e15, 'test'));
  assert.throws(() => timestamp(-9e15, 'test'));
  assert.equal(timestamp(Date.UTC(2026, 0, 1), 'test'), Date.UTC(2026, 0, 1));
  assert.equal(timestamp(0, 'test'), 0);
});
