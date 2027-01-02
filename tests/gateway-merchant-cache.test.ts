import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { approvalFor } from '@gyblos/gateway/managed-pricing';
import { journalCharges } from '@gyblos/gateway/merchant-journal';

import { asMap } from './support/gateway';
import { completion, merchantFlow } from './support/gateway-merchant-flow';
import { fixture, manifest, result } from './support/gateway-merchant-journal';

async function recovered(
  flow: Awaited<ReturnType<typeof merchantFlow>>,
  { requestId, seller }: { requestId: string; seller: string },
) {
  const reply = await flow
    .service()
    .operator.run(
      'receipt',
      { requestId, seller },
      new AbortController().signal,
    );
  assert.equal(reply.status, 200);
  const receipt = await asMap(reply);
  assert.doesNotMatch(JSON.stringify(receipt), /cache-canary|token-/);
  assert.equal(approvalFor(receipt, flow.terms, 1024).approvedAtomic, '82');
  return receipt.usage;
}

async function terminal(reply: Response, stream: boolean) {
  assert.equal(reply.status, 200);
  if (!stream) return asMap(reply);
  const events = (await reply.text()).trim().split('\n\n');
  assert.equal(events.pop(), 'data: [DONE]');
  assert.ok(
    events.every(
      (frame, index) =>
        index === events.length - 1 || !frame.includes('prompt_tokens_details'),
    ),
  );
  const last = events.pop();
  assert.ok(last && last.startsWith('data: '));
  const value: unknown = JSON.parse(last.slice('data: '.length));
  assert.ok(record(value));
  return value;
}

void test('merchant HTTPS carries only measured cache reads in JSON and SSE without changing the approved amount', async (t) => {
  const flow = await merchantFlow(t, {
    actualHttp: true,
    send: async (request) => {
      const id = request.headers.get('x-request-id');
      const body: unknown = await request.json();
      assert.ok(id && record(body));
      return completion(id, body.stream === true, body.stream ? 0 : 19);
    },
  });
  const json = flow.input();
  const stream = flow.input(true);
  const replies = await Promise.all([flow.run(json), flow.run(stream)]);
  for (const [index, response] of replies.entries()) {
    const cached = index === 0 ? 19 : 0;
    const answer = await terminal(response, index === 1);
    assert.deepEqual(answer.usage, {
      prompt_tokens: 25,
      completion_tokens: 128,
      total_tokens: 153,
      prompt_tokens_details: { cached_tokens: cached },
    });
    assert.doesNotMatch(JSON.stringify(answer), /cache-canary/);
    const evidence = approvalFor(answer, flow.terms, 1024);
    assert.equal(evidence.cachedInputTokens, cached);
    assert.equal(evidence.approvedAtomic, '82');
    assert.equal(evidence.costMicros, 83);
    assert.deepEqual(
      await recovered(flow, index === 0 ? json : stream),
      answer.usage,
    );
  }
  assert.equal(
    flow.service().runtime.buyer.buyer.snapshot().cumulativeAtomic,
    '164',
  );
  assert.equal(
    flow.service().runtime.seller.active().snapshot().cumulativeAtomic,
    '164',
  );
  await flow.restart();
  for (const [input, cached] of [
    [json, 19],
    [stream, 0],
  ] as const)
    assert.deepEqual(await recovered(flow, input), {
      prompt_tokens: 25,
      completion_tokens: 128,
      total_tokens: 153,
      prompt_tokens_details: { cached_tokens: cached },
    });
  assert.equal(flow.calls.length, 2);
});

void test('merchant recovery preserves measured hits and misses across repeated usage trailers', async (t) => {
  const readings = [19, 0];
  const flow = await merchantFlow(t, {
    send: async (request) => {
      const id = request.headers.get('x-request-id');
      assert.ok(id);
      const original = completion(id, true, readings.shift());
      const trailer = JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 25, completion_tokens: 128, total_tokens: 153 },
      });
      return new Response(
        (await original.text()).replace(
          'data: [DONE]',
          'data: ' + trailer + '\n\ndata: [DONE]',
        ),
        { headers: original.headers },
      );
    },
  });
  for (const cached_tokens of [19, 0]) {
    const input = flow.input(true);
    const answer = await terminal(await flow.run(input), true);
    const expected = {
      prompt_tokens: 25,
      completion_tokens: 128,
      total_tokens: 153,
      prompt_tokens_details: { cached_tokens },
    };
    assert.deepEqual(answer.usage, expected);
    assert.equal(approvalFor(answer, flow.terms, 1024).approvedAtomic, '82');
    await flow.restart();
    assert.deepEqual(await recovered(flow, input), expected);
  }
});

void test('missing or invalid cache counts stay unknown without interrupting merchant delivery', async (t) => {
  const readings = [undefined, -1, 0.5, 26];
  const flow = await merchantFlow(t, {
    send: async (request) => {
      const id = request.headers.get('x-request-id');
      const body: unknown = await request.json();
      assert.ok(id && record(body));
      return completion(id, body.stream === true, readings.shift());
    },
  });
  for (const stream of [true, false, true, false]) {
    const input = flow.input(stream);
    const answer = await terminal(await flow.run(input), stream);
    assert.deepEqual(answer.usage, {
      prompt_tokens: 25,
      completion_tokens: 128,
      total_tokens: 153,
    });
    assert.equal(approvalFor(answer, flow.terms, 1024).approvedAtomic, '82');
    await flow.restart();
    assert.deepEqual(await recovered(flow, input), answer.usage);
  }
});

void test('cancelling customer delivery keeps the approved line cache count after restart', async (t) => {
  const flow = await merchantFlow(t, {
    send: async (request) => {
      const id = request.headers.get('x-request-id');
      assert.ok(id);
      return completion(id, true, 25);
    },
  });
  const input = flow.input(true);
  const response = await flow.run(input);
  assert.ok(response.body);
  await response.body.cancel();
  await flow.restart();
  assert.deepEqual(await recovered(flow, input), {
    prompt_tokens: 25,
    completion_tokens: 128,
    total_tokens: 153,
    prompt_tokens_details: { cached_tokens: 25 },
  });
  assert.deepEqual(flow.calls, [input.requestId]);
});

void test('a v2 journal without cache metadata resumes its original approval and records new measurements', (t) => {
  const { open, settings } = fixture(t);
  const prior = open();
  const plan = manifest();
  const [first, second] = plan.lines;
  assert.ok(first && second);
  prior.begin(plan);
  const id = prior.active(plan.channelId)?.batchId;
  assert.ok(id);
  prior.reserve(id);
  prior.startAll(id);
  prior.record(id, result(first.requestId));
  prior.close();
  {
    using legacy = new DatabaseSync(settings.path);
    if (
      legacy
        .prepare(
          "SELECT 1 FROM pragma_table_info('lines') WHERE name='cached_input'",
        )
        .get()
    )
      legacy.exec('ALTER TABLE lines DROP COLUMN cached_input');
  }
  const resumed = open();
  assert.equal(
    resumed.record(id, { ...result(second.requestId), cachedInputTokens: 0 }),
    true,
  );
  assert.equal(
    resumed.record(id, { ...result(second.requestId), cachedInputTokens: 2 }),
    false,
  );
  assert.equal(resumed.approve(id, '38'), true);
  resumed.close();
  {
    using previousReader = new DatabaseSync(settings.path);
    assert.equal(
      previousReader.prepare('SELECT version FROM identity').get()?.version,
      2,
    );
    assert.equal(
      previousReader.prepare('SELECT sum(charge) AS total FROM lines').get()
        ?.total,
      30,
    );
  }
  const current = open();
  assert.equal(current.acknowledge(id), true);
  const entry = current.get(id);
  assert.ok(entry);
  assert.deepEqual(
    entry.results.map((line) => line.cachedInputTokens),
    [undefined, 0],
  );
  assert.deepEqual(
    journalCharges(entry),
    plan.lines.map(({ requestId }) => ({ requestId, chargedAtomic: '15' })),
  );
});

void test('unusable cache observations never change an approval or turn an unsent line into usage', (t) => {
  const { open, settings } = fixture(t);
  const db = open();
  const plan = manifest(6);
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  db.startAll(id);
  const readings = [0, -1, 1.5, 3, Number.NaN];
  db.recordMany(
    id,
    plan.lines.map(({ requestId }, i) =>
      i === 5
        ? {
            requestId,
            input: 0,
            output: 0,
            unsent: true,
            chargedAtomic: '0',
            cachedInputTokens: 0,
          }
        : {
            ...result(requestId),
            unsent: false,
            cachedInputTokens: readings[i],
          },
    ),
  );
  assert.deepEqual(
    db.get(id)?.results.map((line) => line.cachedInputTokens),
    [0, undefined, undefined, undefined, undefined, undefined],
  );
  db.close();
  {
    using damaged = new DatabaseSync(settings.path);
    damaged.exec('UPDATE lines SET cached_input=9223372036854775807');
  }
  const current = open();
  assert.equal(current.approve(id, '83'), true);
  assert.equal(current.acknowledge(id), true);
  assert.ok(
    current
      .get(id)
      ?.results.every((line) => line.cachedInputTokens === undefined),
  );
});
