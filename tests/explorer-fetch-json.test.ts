import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { NETWORKS } from '@gyblos/explorer/config';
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

void test('a response beyond the default byte cap is rejected before parsing', async () => {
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

void test('the caller byte cap overrides the default for larger valid responses', async () => {
  const large = `[${'0,'.repeat(600_000)}0]`;
  serve(large);
  await assert.rejects(fetchJson('https://up.test/x', 'test'));
  serve(large);
  const parsed = (await fetchJson(
    'https://up.test/x',
    'test',
    8_388_608,
  )) as unknown[];
  assert.equal(parsed.length, 600_001);
});

void test('malformed utf-8 is rejected rather than lossy-parsed', async () => {
  globalThis.fetch = (async () =>
    new Response(new Uint8Array([0xff, 0xfe, 0xff]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
  await assert.rejects(fetchJson('https://up.test/x', 'test'));
});

void test('a response exactly at the byte cap parses and one byte more rejects', async () => {
  const exact = `[${'1'.repeat(1_048_576 - 2)}]`;
  serve(exact);
  assert.ok(Array.isArray(await fetchJson('https://up.test/x', 'test')));
  serve(exact + ' ');
  await assert.rejects(fetchJson('https://up.test/x', 'test'));
});

void test('an unbounded stream is rejected early rather than consumed whole', async () => {
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('0,'.repeat(10_000)));
    },
  });
  globalThis.fetch = (async () =>
    new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
  await assert.rejects(fetchJson('https://up.test/x', 'test'), /size/);
});

void test('an oversized body stream is cancelled rather than drained', async () => {
  let pulls = 0;
  let cancels = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(600_000).fill(32));
      },
      cancel() {
        cancels++;
      },
    },
    { highWaterMark: 0 },
  );
  globalThis.fetch = (async () =>
    new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
  await assert.rejects(fetchJson('https://up.test/x', 'test'), /size/);
  assert.ok(cancels >= 1);
  assert.equal(pulls, 2);
});

void test('the stats reader admits responses beyond the default cap through its own bound', async () => {
  const { readWindow } = await import('@gyblos/explorer/stats-window');
  const { rollingWindow } = await import('@gyblos/explorer/range');
  const window = rollingWindow(7, Date.parse('2026-11-28T06:10:00Z'), 'UTC');
  const envelope = `{"start":${window.start},"end":${window.end},"pad":"${'0'.repeat(1_500_000)}"}`;
  serve(envelope);
  const body = (await readWindow('models', window, true, NETWORKS.devnet)) as {
    pad: string;
  };
  assert.equal(body.pad.length, 1_500_000);
});
