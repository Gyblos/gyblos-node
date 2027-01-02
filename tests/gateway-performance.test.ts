import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  distribution,
  percentiles,
  performanceReport,
} from '@gyblos/gateway/performance';
import { OutputClock, StreamMeter } from '@gyblos/gateway/usage';
import worker from '@gyblos/gateway/worker';

import { asMap, sampleChat, setupConsole } from './support/gateway';
import { managedGateway } from './support/gateway-managed';

const frame = (delta: unknown) =>
  'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
const trailer =
  'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":11,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens_details":{"reasoning_tokens":2}}}\n\n';
const done = 'data: [DONE]\n\n';
void test('gateway clocks split SSE frames, skip role and empty deltas, and freeze before usage', () => {
  let now = 20;
  const clock = new OutputClock(() => now);
  const meter = new StreamMeter(clock);
  meter.add(
    ': heartbeat\n' +
      frame({ role: 'assistant' }) +
      frame({ content: '', tool_calls: [] }) +
      frame({ tool_calls: [{ index: 0, function: { arguments: '' } }] }),
  );
  const reason = frame({ reasoning_content: 'secret-canary' });
  meter.add(reason.slice(0, 12));
  now = 60;
  meter.add(reason.slice(12));
  now = 90;
  meter.add(
    frame({ tool_calls: [{ index: 0, function: { name: 'tool-canary' } }] }),
  );
  now = 150;
  meter.add(frame({ content: 'answer-canary' }));
  now = 350;
  meter.add(frame({ content: 'next' }));
  now = 1000;
  meter.add(trailer + done);
  assert.deepEqual(clock.values(meter.tokens), {
    first: 60,
    text: 150,
    reasoning: 60,
    tool: 90,
    tps: null,
    cached: 3,
    reasoningTokens: 2,
  });
  assert.ok(!JSON.stringify(clock).includes('canary'));
});
void test('text-only decode uses last text instead of DONE and does not infer missing counts', () => {
  let now = 50;
  const clock = new OutputClock(() => now);
  const meter = new StreamMeter(clock);
  meter.add(frame({ content: 'a' }));
  now = 250;
  meter.add(frame({ content: 'b' }));
  now = 700;
  meter.add(
    'data: {"usage":{"prompt_tokens":1,"completion_tokens":11}}\n' + done,
  );
  assert.equal(clock.values(meter.tokens).tps, 50);
  assert.equal(clock.values(null).tps, null);
  assert.equal(clock.values({ input: 1, output: 1 }).tps, null);
  assert.equal(clock.values(meter.tokens).cached, null);
});
void test('exact nearest rank and merged hourly buckets handle missing samples, bounds and overflow', () => {
  const ranks = percentiles(Array.from({ length: 100 }, (_, i) => i + 1));
  assert.deepEqual(
    [ranks.p50, ranks.p90, ranks.p95, ranks.p99],
    [50, 90, 95, 99],
  );
  assert.equal(percentiles([]).p99, null);
  assert.equal(percentiles([null, 0]).p50, 0);
  assert.equal(percentiles([null, 0]).coverage, 0.5);
  assert.equal(percentiles([0, 0, 4]).p50, 0);
  const buckets = distribution([
    ...Array.from({ length: 99 }, () => ({ started: 0, first: 100 })),
    { started: 3600000, first: 60001 },
    { started: 86400000, first: 60000 },
  ]);
  assert.equal(buckets.days[0]?.p95, 100);
  assert.equal(buckets.days[0]?.overflow, 1);
  assert.equal(buckets.days[1]?.p99, 60000);
  assert.equal(buckets.hours[1]?.p99, null);
});
async function pilot(t: TestContext, enabled = true) {
  const pending: Promise<unknown>[] = [];
  let time = 0;
  let stream = true;
  let fragments = [
    frame({ content: 'a' }),
    frame({ content: 'b' }),
    trailer,
    done,
  ];
  const f = await setupConsole({
    metrics: { now: () => time, waitUntil: (task) => pending.push(task) },
    bridge: async (_account, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      if (command === 'poll') return Response.json({ accountId: _account.id });
      if (command === 'models') return Response.json({ models: [] });
      if (!stream)
        return Response.json({
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 8 },
        });
      const parts = [...fragments];
      return new Response(
        new ReadableStream(
          {
            pull(out) {
              const part = parts.shift();
              time += 50;
              if (part) out.enqueue(new TextEncoder().encode(part));
              else out.close();
            },
          },
          { highWaterMark: 0 },
        ),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  t.after(() => f.db.raw.close());
  if (enabled) Object.assign(f.env, { INFERENCE_METRICS: '1' });
  const cookie = await f.session();
  return {
    ...f,
    cookie,
    chat: (parts?: string[], s = true) => {
      if (parts) fragments = parts;
      stream = s;
      return f.request(
        '/api/console/chat',
        { ...sampleChat, stream: s },
        cookie,
      );
    },
    flush: () => Promise.all(pending),
    summary: async (token = cookie) =>
      asMap(await f.request('/api/console/summary', undefined, token)),
  };
}
void test('only successful streams contribute to timings, with terminal errors and tenants separated', async (t) => {
  const f = await pilot(t);
  assert.ok((await (await f.chat()).text()).includes('[DONE]'));
  await (await f.chat([frame({ tool_calls: [{ id: 'x' }] }), done])).text();
  await (
    await f.chat([frame({ content: 'a' }), 'data: {"error":true}\n'])
  ).text();
  await (await f.chat(undefined, false)).text();
  await f.flush();
  const result = performanceReport.parse((await f.summary()).performance);
  assert.equal(result.overall.total, 4);
  assert.equal(result.overall.interrupted, 1);
  assert.equal(result.overall.success, 3);
  assert.equal(result.overall.first.eligible, 2);
  assert.equal(result.overall.text.samples, 1);
  assert.equal(result.overall.tool.samples, 1);
  assert.equal(result.overall.first.p50, 50);
  assert.equal(result.overall.duration.samples, 3);
  const other = await f.session('guest');
  assert.equal(
    performanceReport.parse((await f.summary(other)).performance).overall.total,
    0,
  );
});
void test('disabled instrumentation adds no timing rows, broken optional storage cannot break chat or summary', async (t) => {
  const f = await pilot(t, false);
  const body = await (await f.chat()).text();
  assert.ok(body.includes('[DONE]'));
  assert.equal((await f.summary()).performance, undefined);
  f.db.raw.exec('DROP TABLE inference_timings');
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  assert.equal(await (await f.chat()).text(), body);
  await f.flush();
  assert.equal((await f.summary()).performance, null);
});

void test('cancellation on either side of output and a failed terminal write stay outside successful samples', async (t) => {
  const f = await pilot(t);
  for (const delta of [{ role: 'assistant' }, { content: 'answer' }]) {
    const reader = (
      await f.chat([frame(delta), frame({ role: 'assistant' }), done])
    ).body?.getReader();
    assert.ok(reader);
    await reader.read();
    await reader.cancel();
  }
  f.db.raw.exec(
    "CREATE TRIGGER unavailable BEFORE UPDATE OF status ON requests BEGIN SELECT RAISE(ABORT,'synthetic'); END",
  );
  assert.ok((await (await f.chat()).text()).includes('[DONE]'));
  await f.flush();
  const { overall } = performanceReport.parse((await f.summary()).performance);
  assert.equal(overall.cancelled, 2);
  assert.equal(overall.cancelledFirst.samples, 1);
  assert.equal(overall.beforeOutput, 1);
  assert.equal(overall.incomplete, 1);
  assert.equal(overall.success, 0);
  assert.equal(overall.first.p50, null);
});
void test('authenticated access, denied funding and managed captures remain separate even with a broken sink', async (t) => {
  const tasks: Promise<unknown>[] = [];
  const f = await managedGateway(t, undefined, {
    now: () => 10,
    waitUntil: (task) => tasks.push(task),
  });
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  const key = await f.issue(true);
  assert.equal(
    (await f.request('/v1/models', undefined, '', key.secret)).status,
    200,
  );
  assert.equal((await f.post(key.secret)).status, 402);
  await f.fund();
  assert.equal((await f.post(key.secret)).status, 200);
  await Promise.all(tasks);
  const result = performanceReport.parse((await f.summary()).performance);
  assert.deepEqual(result.access.map((row) => row.code).sort(), [200, 402]);
  assert.equal(result.overall.total, 1);
  assert.ok(result.groups.some((row) => row.label.startsWith('Seller 1')));
  assert.ok(!JSON.stringify(result).includes(f.seller.seller));
  f.db.raw.exec(
    "CREATE TRIGGER unavailable BEFORE INSERT ON inference_timings BEGIN SELECT RAISE(ABORT,'synthetic'); END",
  );
  assert.equal((await f.post(key.secret)).status, 200);
  await Promise.all(tasks);
  assert.equal((await f.balance()).availableMicros, 4_999_600);
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal(
    (await f.request('/api/console/keys/revoke', { id: key.id }, f.cookie))
      .status,
    200,
  );
  const report = performanceReport.parse((await f.summary()).performance);
  assert.equal(report.overall.missing, 1);
  assert.ok(report.groups.some((row) => row.label.includes('Synthetic')));
  assert.ok(!JSON.stringify(report).includes(key.secret));
});
void test('the window covers more than recent activity and isolates tenants using the same model', async (t) => {
  const f = await pilot(t);
  await (await f.chat()).text();
  await f.flush();
  f.db.raw.exec(
    "WITH RECURSIVE copies(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM copies WHERE i<81) INSERT INTO requests(id,owner,key_id,provider,model,status,started) SELECT 'other-'||i,owner,key_id,provider,model,status,CASE WHEN i=81 THEN 0 ELSE started END FROM requests CROSS JOIN copies",
  );
  const guest = await f.session('guest');
  await (await f.request('/api/console/chat', sampleChat, guest)).text();
  await f.flush();
  const summary = await f.summary();
  assert.ok(Array.isArray(summary.recent));
  assert.equal(summary.recent.length, 80);
  assert.equal(performanceReport.parse(summary.performance).overall.total, 81);
  assert.equal(
    performanceReport.parse((await f.summary(guest)).performance).overall.total,
    1,
  );
});
void test('invalid usage details, interleaved choices and unreliable clocks never produce a text rate', () => {
  for (const reason of ['details', 'choices', 'clock']) {
    let time = 0;
    const clock = new OutputClock(() =>
      reason === 'clock' && time === 0 ? null : time,
    );
    const meter = new StreamMeter(clock);
    meter.add(frame({ content: 'first' }));
    time = 1;
    meter.add(
      'data: ' +
        JSON.stringify({
          choices: [
            {
              index: reason === 'choices' ? 1 : 0,
              delta: { content: 'second' },
            },
          ],
        }) +
        '\n',
    );
    time = 2;
    meter.add(frame({ content: 'third' }));
    meter.add(
      'data: ' +
        JSON.stringify({
          usage: {
            prompt_tokens: 2,
            completion_tokens: 3,
            prompt_tokens_details: { cached_tokens: 5 },
            completion_tokens_details: {
              reasoning_tokens: reason === 'details' ? 4 : 0,
            },
          },
        }) +
        '\n' +
        done,
    );
    const values = clock.values(meter.tokens);
    assert.equal(values.cached, null);
    assert.equal(values.tps, null, reason);
    if (reason === 'clock') assert.equal(values.first, null);
  }
});

void test('Worker ties refusals to valid accounts only and prunes old timing and access data after opt-out', async (t) => {
  const f = await pilot(t);
  const tasks: Promise<unknown>[] = [];
  const bindings = {
    ...f.env,
    INFERENCE_METRICS: '1',
    HOSTS: { getByName: () => assert.fail('no buyer') },
    ASSETS: { fetch: () => assert.fail('no assets') },
    LOGIN_LIMITER: { limit: async () => ({ success: true }) },
  };
  const key = await asMap(
    await f.request(
      '/api/console/keys',
      { name: 'Synthetic', limit: 3, external: false },
      f.cookie,
    ),
  );
  assert.equal(typeof key.secret, 'string');
  const refuse = (secret: unknown) =>
    worker.fetch(
      new Request(f.env.API_ORIGIN + '/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + String(secret),
          'content-type': 'application/json',
        },
        body: '{}',
      }),
      bindings,
      {
        waitUntil: (task) => tasks.push(task),
        passThroughOnException: () => assert.fail(),
        props: {},
      },
    );
  assert.equal((await refuse('invalid')).status, 401);
  assert.equal(tasks.length, 0);
  assert.equal((await refuse(key.secret)).status, 400);
  await Promise.all(tasks);
  await (await f.chat()).text();
  await f.flush();
  const count = () =>
    f.db.raw
      .prepare(
        'SELECT (SELECT COUNT(*) FROM inference_timings) AS timings,(SELECT SUM(total) FROM inference_access) AS access',
      )
      .get();
  assert.deepEqual({ ...count() }, { timings: 1, access: 1 });
  f.db.raw.exec(
    'UPDATE requests SET started=0;UPDATE inference_access SET day=0',
  );
  await worker.scheduled({}, { ...bindings, INFERENCE_METRICS: '0' });
  assert.deepEqual({ ...count() }, { timings: 0, access: null });
});

void test('a large report preserves exact ranks across tied page boundaries beyond 7500 calls', async (t) => {
  const f = await pilot(t);
  await (await f.chat()).text();
  await f.flush();
  f.db.raw.exec(`
WITH RECURSIVE xs(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM xs WHERE i<8201)
INSERT INTO requests(id,owner,key_id,provider,model,status,started) SELECT 'volume-'||i,owner,key_id,provider,model,status,started FROM requests CROSS JOIN xs;
INSERT INTO inference_timings(id,version,streamed,duration,first_output,first_text,finalized,outcome)
SELECT id,1,1,10000,CAST(substr(id,8) AS INTEGER),1,1,'ok' FROM requests WHERE id LIKE 'volume-%';
`);
  const data = performanceReport.parse((await f.summary()).performance);
  assert.equal(data.overall.total, 8202);
  assert.equal(data.overall.first.samples, 8202);
  assert.equal(data.overall.first.p95, 7791);
  assert.equal(data.firstOutput.days[0]?.samples, 8202);
  assert.ok(data.groups.some((row) => row.metrics.total === 8202));
});
