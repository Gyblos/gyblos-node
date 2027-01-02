import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import { asMap, sampleChat, setupConsole } from './support/gateway';
import { managedGateway, paidReply } from './support/gateway-managed';

const overview = '/api/console/summary';

function only(rows: unknown) {
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, 1);
  const [row] = rows.filter(record);
  assert.ok(row);
  return row;
}

void test('managed usage records cached input without a discount and trusts approved counts in Activity', async (t) => {
  const frame = paidReply();
  const usage = {
    ...frame.usage,
    prompt_tokens_details: { cached_tokens: 6 },
  };
  const f = await managedGateway(t, async () =>
    Response.json({ ...frame, usage }),
  );
  await f.fund();
  const key = await f.spend();
  const reply = await f.post(key);
  assert.equal(reply.status, 200);
  assert.deepEqual((await asMap(reply)).usage, usage);
  assert.equal((await f.balance()).availableMicros, 4999800);
  const stored = f.db.raw
    .prepare(
      'SELECT cached_input,cached_input_rate,approved,cost FROM managed_calls',
    )
    .get();
  assert.ok(stored);
  assert.deepEqual(
    { ...stored },
    {
      cached_input: 6,
      cached_input_rate: null,
      approved: '197',
      cost: 200,
    },
  );
  f.db.raw.prepare('UPDATE requests SET cached_input=NULL,input=NULL').run();
  const summary = await f.summary();
  assert.equal(only(summary.recent).cachedInputTokens, 6);
  for (const rows of [summary.byKey, summary.byModel, summary.days]) {
    const row = only(rows);
    assert.equal(row.input, 10);
    assert.equal(row.cachedInputTokens, 6);
    assert.equal(row.cacheReportedInputTokens, 10);
    assert.equal(row.cacheReportedRequests, 1);
  }
});

void test('BYOK JSON and SSE distinguish zero from missing and omit invalid cache counts from the denominator', async (t) => {
  const samples = [
    { input: 12, cached: 6, stream: false },
    { input: 8, cached: 0, stream: true },
    { input: 14, cached: undefined, stream: false },
    { input: 9, cached: 10, stream: true },
  ];
  let next = 0;
  const f = await setupConsole({
    upstream: async () => {
      const sample = samples[next++];
      assert.ok(sample);
      const frame = {
        choices: [{ message: { content: 'private-output-canary' } }],
        usage: {
          prompt_tokens: sample.input,
          completion_tokens: 3,
          ...(sample.cached === undefined
            ? {}
            : { prompt_tokens_details: { cached_tokens: sample.cached } }),
        },
      };
      if (!sample.stream) return Response.json(frame);
      return new Response(
        'data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  t.after(() => f.db.raw.close());
  const cookie = await f.session();
  assert.equal(
    (
      await f.request(
        '/api/console/connections',
        {
          provider: 'openai',
          model: 'synthetic',
          secret: 'synthetic-provider-secret',
        },
        cookie,
      )
    ).status,
    200,
  );
  for (const { stream } of samples) {
    const reply = await f.request(
      '/api/console/chat',
      { ...sampleChat, model: 'openai/synthetic', stream },
      cookie,
    );
    assert.equal(reply.status, 200);
    await reply.text();
  }
  const stats = await asMap(await f.request(overview, undefined, cookie));
  assert.ok(Array.isArray(stats.recent));
  const rows = stats.recent.filter(record);
  assert.equal(rows.length, samples.length);
  for (const row of rows) {
    assert.equal(row.costMicros, null);
    assert.equal(row.heldMicros, 0);
  }
  assert.equal(f.calls.includes('chat'), false);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) AS n FROM managed_calls').get()?.n,
    0,
  );
  for (const { input, cached } of samples)
    assert.equal(
      rows.find((row) => row.input === input)?.cachedInputTokens,
      cached !== undefined && cached <= input ? cached : null,
    );
  for (const series of [stats.byKey, stats.byModel, stats.days]) {
    const row = only(series);
    assert.equal(row.total, 4);
    assert.equal(row.input, 43);
    assert.equal(row.output, 12);
    assert.equal(row.cachedInputTokens, 6);
    assert.equal(row.cacheReportedInputTokens, 20);
    assert.equal(row.cacheReportedRequests, 2);
  }
  assert.doesNotMatch(
    JSON.stringify(stats),
    /private-output-canary|request-canary/,
  );
  const other = await asMap(
    await f.request(overview, undefined, await f.session('guest')),
  );
  assert.deepEqual(other.recent, []);
  assert.deepEqual(other.byModel, []);
});

void test('requests without cache evidence leave unknown counts null instead of zero', async (t) => {
  const f = await setupConsole();
  t.after(() => f.db.raw.close());
  const cookie = await f.session();
  assert.equal(
    (await f.request('/api/console/chat', sampleChat, cookie)).status,
    200,
  );
  const stats = await asMap(await f.request(overview, undefined, cookie));
  assert.equal(only(stats.recent).cachedInputTokens, null);
  for (const series of [stats.byKey, stats.byModel, stats.days]) {
    const row = only(series);
    assert.equal(row.cachedInputTokens, null);
    assert.equal(row.cacheReportedInputTokens, null);
    assert.equal(row.cacheReportedRequests, 0);
  }
});
