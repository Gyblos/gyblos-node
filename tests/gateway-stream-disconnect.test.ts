import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { performanceReport } from '@gyblos/gateway/performance';

import { batchDeferred } from './support/batch-deferred';
import { asMap, sampleChat, setupConsole } from './support/gateway';
import {
  chatPath,
  managedGateway,
  paidInput,
  paidReply,
  summaryPath,
} from './support/gateway-managed';

function buffered(approved = false) {
  let stops = 0;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(out) {
      out.enqueue(
        encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'),
      );
      if (approved)
        out.enqueue(
          encoder.encode(
            'data: ' + JSON.stringify(paidReply()) + '\n\ndata: [DONE]\n\n',
          ),
        );
    },
    cancel() {
      stops++;
    },
  });
  return {
    get stops() {
      return stops;
    },
    send: async () =>
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  };
}

async function openStream(
  t: TestContext,
  f: Pick<Awaited<ReturnType<typeof setupConsole>>, 'app' | 'env'>,
  key: string,
  input: typeof sampleChat,
) {
  const controller = new AbortController();
  const jobs: Promise<unknown>[] = [];
  const response = await f.app.request(
    f.env.API_ORIGIN + chatPath,
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ...input, stream: true }),
      signal: controller.signal,
    },
    f.env,
    {
      props: {},
      passThroughOnException: () => assert.fail('unexpected passthrough'),
      waitUntil: (job: Promise<unknown>) => jobs.push(job),
    },
  );
  t.after(async () => {
    controller.abort();
    await response.body?.cancel().catch(() => {});
    await Promise.all(jobs);
  });
  assert.equal(response.status, 200);
  assert.ok(response.body);
  return { body: response.body, controller, jobs };
}

for (const route of ['BYOK', 'dedicated buyer']) {
  void test(
    'a buffered ' +
      route +
      ' disconnect releases its activity slot without a reader',
    async (t) => {
      const stream = buffered();
      const external = route === 'BYOK';
      const f = await setupConsole({
        upstream: async () => {
          assert.equal(external, true);
          return stream.send();
        },
        bridge: async (account, command) => {
          if (command === 'start')
            return Response.json({ userCode: 'DEMO-1234', expiresIn: 900 });
          if (command === 'poll')
            return Response.json({ accountId: account.id });
          assert.equal(command, 'chat');
          assert.equal(external, false);
          return stream.send();
        },
      });
      t.after(() => f.db.raw.close());
      const cookie = await f.session();
      if (external) {
        const save = await f.request(
          '/api/console/connections',
          {
            provider: 'openai',
            model: 'test',
            secret: 'synthetic-provider-secret',
          },
          cookie,
        );
        assert.equal(save.status, 200);
      }
      const key = await asMap(
        await f.request(
          '/api/console/keys',
          { name: 'Stream', external, limit: 5 },
          cookie,
        ),
      );
      assert.ok(typeof key.secret === 'string');
      const model = external ? 'openai/test' : sampleChat.model;
      const { controller, jobs } = await openStream(t, f, key.secret, {
        ...sampleChat,
        model,
      });
      controller.abort();
      await Promise.all(jobs);
      const { recent } = await asMap(
        await f.request(summaryPath, undefined, cookie),
      );
      assert.ok(Array.isArray(recent));
      assert.equal(recent[0]?.status, 'cancelled');
      assert.equal(recent[0]?.keyId, key.id);
      assert.equal(stream.stops, 1);
      assert.equal(jobs.length, 1);
    },
  );
}

void test('a buffered managed disconnect frees the activity slot but keeps the unverified hold and its place on the seller', async (t) => {
  const stream = buffered();
  const f = await managedGateway(t, stream.send);
  await f.fund();
  const key = await f.spend();
  const { controller, jobs } = await openStream(t, f, key, paidInput);
  controller.abort();
  await Promise.all(jobs);
  const { recent } = await f.summary();
  assert.ok(Array.isArray(recent));
  assert.equal(recent[0]?.status, 'cancelled');
  assert.equal(recent[0]?.heldMicros, 502000);
  assert.equal(stream.stops, 1);
  assert.equal(jobs.length, 1);
  assert.equal((await f.post(key)).status, 429);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(
    (await f.entries()).map((row) => row.kind),
    ['hold', 'topup'],
  );
});

void test('a disconnect during a verified capture keeps that one settlement alive', async (t) => {
  const stream = buffered(true);
  const f = await managedGateway(t, stream.send);
  await f.fund();
  const { body, controller, jobs } = await openStream(
    t,
    f,
    await f.spend(),
    paidInput,
  );
  const entered = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const batch = f.db.batch;
  f.db.batch = async (statements) => {
    f.db.batch = batch;
    entered.resolve();
    await resume.promise;
    return batch(statements);
  };
  const reply = new Response(body).text().catch(() => {});
  try {
    await entered.promise;
    controller.abort();
    assert.equal(jobs.length, 1);
    const finished = await Promise.race([
      Promise.all(jobs).then(() => true),
      setImmediate(false),
    ]);
    assert.equal(finished, false);
  } finally {
    resume.resolve();
    await reply;
    await Promise.all(jobs);
  }
  assert.equal(stream.stops, 1);
  assert.deepEqual(
    (await f.entries()).map((row) => [row.kind, row.amountMicros]),
    [
      ['capture', 200],
      ['hold', 502000],
      ['topup', 5_000_000],
    ],
  );
  const { recent } = await f.summary();
  assert.ok(Array.isArray(recent));
  assert.equal(recent[0]?.status, 'cancelled');
  assert.equal(recent[0]?.heldMicros, 0);
  assert.equal(recent[0]?.costMicros, 200);
});

for (const path of [chatPath, '/v1/messages', '/v1/responses']) {
  void test(
    path +
      ' keeps the approved JSON charge without counting a cancelled delivery',
    async (t) => {
      const controller = new AbortController();
      const jobs: Promise<unknown>[] = [];
      const f = await managedGateway(
        t,
        async () => {
          const batch = f.db.batch;
          f.db.batch = async (statements) => {
            f.db.batch = batch;
            const result = await batch(statements);
            controller.abort();
            return result;
          };
          return Response.json(paidReply());
        },
        { now: Date.now, waitUntil: (task) => jobs.push(task) },
      );
      Object.assign(f.env, { INFERENCE_METRICS: '1' });
      await f.fund();
      const key = await f.spend();
      const body =
        path === '/v1/responses'
          ? {
              model: paidInput.model,
              input: 'synthetic',
              max_output_tokens: 100,
              stream: true,
            }
          : { ...paidInput, stream: path !== chatPath };
      const reply = await f.app.request(
        f.env.API_ORIGIN + path,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + key,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        },
        f.env,
      );
      await Promise.all(jobs);
      const { recent, performance } = await f.summary();
      assert.ok(Array.isArray(recent));
      assert.equal(recent.length, 1);
      assert.equal(recent[0]?.status, 'cancelled');
      assert.equal(recent[0]?.heldMicros, 0);
      assert.equal(recent[0]?.costMicros, 200);
      assert.equal(recent[0]?.input, 10);
      assert.equal(recent[0]?.output, 5);
      assert.equal(
        (await f.entries()).filter((row) => row.kind === 'capture').length,
        1,
      );
      const { overall } = performanceReport.parse(performance);
      assert.equal(overall.success, 0);
      assert.equal(overall.cancelled, 1);
      assert.equal(overall.beforeOutput, path === chatPath ? 0 : 1);
      assert.equal(reply.headers.get('x-request-id'), recent[0]?.id);
      assert.equal(reply.headers.get('x-should-retry'), 'false');
      assert.equal(reply.status, path === '/v1/responses' ? 400 : 502);
      const error = await reply.text();
      assert.match(error, /upstream_interrupted/);
      assert.doesNotMatch(
        error,
        /response-canary|message_stop|response\.completed/,
      );
      if (path === '/v1/responses') assert.match(error, /invalid_prompt/);
    },
  );
}
