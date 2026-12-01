import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { readExactModel } from '@gyblos/explorer/stats-window';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const MODEL = { modelId: 'rare-model', variant: null, quantization: null };

function serve(body: unknown, capture?: { url?: string }) {
  globalThis.fetch = (async (input: unknown) => {
    if (capture) capture.url = String(input);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

void test('an exact read matches the identity row and encodes the query', async () => {
  const capture: { url?: string } = {};
  serve(
    {
      models: [{ modelId: 'rare-model', variant: null, quantization: null }],
    },
    capture,
  );
  const rows = await readExactModel({
    modelId: 'org/rare model',
    variant: 'fp16',
    quantization: null,
  });
  assert.equal(rows.length, 0);
  const url = new URL(capture.url ?? 'https://x');
  assert.equal(url.searchParams.get('model'), 'org/rare model');
  assert.equal(url.searchParams.get('variant'), 'fp16');
  assert.equal(url.searchParams.has('quantization'), false);
  assert.equal(url.searchParams.get('range'), 'all');
});

void test('matching rows are evidence; foreign rows are filtered out', async () => {
  serve({
    models: [
      { modelId: 'rare-model', variant: null, quantization: null, free: {} },
      { modelId: 'other-model', variant: null, quantization: null },
      { modelId: 'rare-model', variant: 'fp16', quantization: null },
    ],
  });
  const rows = await readExactModel(MODEL);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.modelId, 'rare-model');
});

void test('a capped leaderboard answer without the exact row yields no evidence', async () => {
  serve({
    models: Array.from({ length: 100 }, (_, index) => ({
      modelId: `popular-${index}`,
      variant: null,
      quantization: null,
    })),
  });
  assert.equal((await readExactModel(MODEL)).length, 0);
});

void test('a malformed answer fails rather than fabricating evidence', async () => {
  serve({ models: 'not-an-array' });
  await assert.rejects(readExactModel(MODEL));
});

void test('a window leaderboard hit evidences activity when the exact lookup is negative', async () => {
  const { modelEvidence } = await import('@gyblos/explorer/model-page');
  const model = { modelId: 'rare-model', variant: null, quantization: null };
  const base = {
    model,
    discovery: { models: [], sellers: [], error: 'x' },
    complete: { models: [], days: [] },
    history: { series: [] },
  };
  const hit = { models: [{ ...model }] };
  assert.equal(
    modelEvidence({ ...base, collector: hit, activity: false } as never)
      .evidenced,
    true,
  );
  assert.equal(
    modelEvidence({
      ...base,
      collector: { models: [] },
      activity: null,
    } as never).evidenced,
    false,
  );
});
