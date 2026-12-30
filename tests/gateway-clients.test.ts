import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import { asMap, sampleChat, setupConsole } from './support/gateway';
import { managedGateway, paidReply } from './support/gateway-managed';
import { openGateway } from './support/gateway-open';

const messages = '/v1/messages';
const responses = '/v1/responses';
const claude = { ...sampleChat, max_tokens: 100 };
const codex = {
  model: sampleChat.model,
  input: 'synthetic',
  max_output_tokens: 100,
};
const bearer = (key: string) => ({ authorization: 'Bearer ' + key });
const apiKey = (key: string) => ({ 'x-api-key': key });

function post(
  f: Pick<Awaited<ReturnType<typeof setupConsole>>, 'app' | 'env'>,
  path: string,
  headers: Record<string, string>,
  body: unknown,
) {
  return f.app.request(
    f.env.API_ORIGIN + path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    },
    f.env,
  );
}

void test('agent routes authenticate before reading input and keep key scopes and revocation', async (t) => {
  const f = await openGateway(t);
  const alice = await f.join(301);
  const bob = await f.join(302);
  const denied = await post(f, messages, {}, null);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('x-should-retry'), 'false');
  const error = await asMap(denied);
  assert.equal(error.type, 'error');
  assert.ok(record(error.error));
  assert.equal(error.error.type, 'authentication_error');
  const mixed = { ...apiKey(alice.secret), ...bearer(bob.secret) };
  assert.equal((await post(f, messages, mixed, claude)).status, 401);
  assert.equal(
    (await post(f, responses, apiKey(alice.secret), codex)).status,
    401,
  );
  const external = { ...claude, model: 'openai/test' };
  assert.equal(
    (await post(f, messages, apiKey(alice.secret), external)).status,
    403,
  );
  assert.equal(
    (await alice.consoleCall('keys/revoke', { id: alice.keyId })).status,
    200,
  );
  assert.equal(
    (await post(f, messages, apiKey(alice.secret), claude)).status,
    401,
  );
  assert.equal(
    (await post(f, responses, bearer(alice.secret), codex)).status,
    401,
  );
  assert.deepEqual(f.calls, []);
});

void test('Messages and Responses share the buyer, daily quota and measured cache usage with chat', async (t) => {
  const calls: unknown[] = [];
  const f = await openGateway(t, async (account, command, body) => {
    assert.equal(account.id, 'free-a');
    assert.equal(command, 'chat');
    calls.push(body);
    return Response.json({
      ...paidReply(),
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 3 },
      },
      internal: 'upstream-private',
    });
  });
  const actor = await f.join(303, 2);
  const key = actor.secret;
  const schema = { type: 'object', properties: {} };
  const first = await post(f, messages, apiKey(key), {
    ...claude,
    tools: [{ name: 'look', input_schema: schema }],
  });
  assert.equal(first.status, 200);
  assert.ok(first.headers.get('x-request-id'));
  const message = await asMap(first);
  assert.equal(message.type, 'message');
  assert.match(JSON.stringify(message.content), /response-canary/);
  const second = await post(f, responses, bearer(key), {
    ...codex,
    tools: [{ type: 'function', name: 'look', parameters: schema }],
  });
  assert.equal(second.status, 200);
  const response = await asMap(second);
  assert.equal(response.object, 'response');
  assert.match(JSON.stringify(response.output), /response-canary/);
  assert.doesNotMatch(
    JSON.stringify([message, response]),
    /gyblos_payment|upstream-private/,
  );
  assert.equal((await actor.chat()).status, 429);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.ok(record(call) && Array.isArray(call.tools));
    assert.equal(call.tools[0]?.function.name, 'look');
    assert.equal(call.max_tokens ?? call.max_completion_tokens, 100);
  }
  const summary = await asMap(await actor.consoleCall('summary'));
  assert.ok(Array.isArray(summary.recent));
  assert.equal(summary.recent.length, 2);
  for (const item of summary.recent) {
    assert.equal(item.status, 'ok');
    assert.equal(item.keyId, actor.keyId);
    assert.equal(item.cachedInputTokens, 3);
  }
  assert.doesNotMatch(
    JSON.stringify(summary),
    /request-canary|response-canary|upstream-private/,
  );
});

void test('agent input limits apply before a request can consume quota', async (t) => {
  const f = await openGateway(t);
  const actor = await f.join(304);
  const headers = bearer(actor.secret);
  const room = 512 * 1024 - JSON.stringify({ ...codex, input: '' }).length;
  for (const [path, body, status] of [
    [messages, { ...claude, max_tokens: 4097 }, 400],
    [responses, { ...codex, max_output_tokens: 4097 }, 400],
    [responses, { ...codex, input: 'x'.repeat(512 * 1024) }, 413],
    [responses, { ...codex, input: 'x'.repeat(room) }, 413],
    [messages, { ...claude, messages: [] }, 400],
  ] as const) {
    const reply = await post(f, path, headers, body);
    assert.equal(reply.status, status);
    assert.equal(reply.headers.get('x-should-retry'), 'false');
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(
    (await asMap(await actor.consoleCall('summary'))).recent,
    [],
  );
});

void test('managed Messages and Responses preserve one operation, capture and id across formats', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.spend();
  const idempotency = { 'idempotency-key': 'one-managed-operation' };
  const one = await post(
    f,
    messages,
    { ...apiKey(key), ...idempotency },
    { ...claude, model: 'managed/first' },
  );
  assert.equal(one.status, 200);
  assert.doesNotMatch(
    await one.text(),
    /gyblos_payment|approvedAtomic|gyblos_execution/,
  );
  const replay = await post(
    f,
    responses,
    { ...bearer(key), ...idempotency },
    { ...codex, model: 'managed/first' },
  );
  assert.equal(replay.status, 409);
  assert.equal(
    replay.headers.get('x-request-id'),
    one.headers.get('x-request-id'),
  );
  assert.equal(replay.headers.get('x-should-retry'), 'false');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(
    (await f.entries()).map((row) => row.kind),
    ['capture', 'hold', 'topup'],
  );
  assert.equal((await f.balance()).heldMicros, 0);
});

void test('an ambiguous managed Responses result suppresses Codex retries and preserves the hold', async (t) => {
  const f = await managedGateway(t, async () =>
    Response.json({ error: { message: 'private-error' } }, { status: 503 }),
  );
  await f.fund();
  const answer = await post(f, responses, bearer(await f.spend()), {
    ...codex,
    model: 'managed/first',
  });
  assert.equal(answer.status, 400);
  assert.ok(answer.headers.has('x-request-id'));
  assert.equal(answer.headers.get('x-should-retry'), 'false');
  const { error } = await asMap(answer);
  assert.ok(record(error));
  assert.equal(error.code, 'invalid_prompt');
  assert.equal(error.gyblos_code, 'payment_pending_review');
  assert.doesNotMatch(JSON.stringify(error), /private-error/);
  assert.equal((await f.balance()).heldMicros, 502000);
  assert.equal(f.calls.length, 1);
});

for (const path of [messages, responses]) {
  void test(
    path + ' never emits success on an unverified paid stream',
    async (t) => {
      const f = await managedGateway(
        t,
        async () =>
          new Response(
            'data: {"choices":[{"index":0,"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      );
      await f.fund();
      const request = path === messages ? claude : codex;
      const response = await post(f, path, bearer(await f.spend()), {
        ...request,
        model: 'managed/first',
        stream: true,
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(
        body,
        path === messages ? /event: error/ : /event: (response.failed|error)/,
      );
      assert.doesNotMatch(
        body,
        /message_stop|response\.completed|gyblos_payment|\[DONE\]/,
      );
      assert.equal((await f.balance()).heldMicros, 502000);
      const { recent } = await f.summary();
      assert.ok(Array.isArray(recent));
      assert.equal(recent[0]?.status, 'interrupted');
    },
  );

  void test(
    path +
      ' streams BYOK without forwarding the caller key or upstream private details',
    async (t) => {
      const incoming: Request[] = [];
      const f = await setupConsole({
        upstream: async (req) => {
          incoming.push(req);
          const frame = {
            choices: [{ index: 0, delta: { content: 'visible' } }],
            metadata: 'private-metadata',
          };
          const stop = {
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 8, completion_tokens: 1 },
          };
          return new Response(
            [frame, stop]
              .map((row) => 'data: ' + JSON.stringify(row) + '\n\n')
              .join('') + 'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
      });
      t.after(() => f.db.raw.close());
      const cookie = await f.session();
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
      const key = await asMap(
        await f.request(
          '/api/console/keys',
          { name: 'Agent', external: true, limit: 4 },
          cookie,
        ),
      );
      assert.ok(typeof key.secret === 'string');
      const headers =
        path === messages ? apiKey(key.secret) : bearer(key.secret);
      const body = path === messages ? claude : codex;
      const reply = await post(
        f,
        path,
        { ...headers, 'x-gyblos-workspace': 'private-workspace' },
        { ...body, model: 'openai/test', stream: true },
      );
      assert.equal(reply.status, 200);
      const stream = await reply.text();
      assert.match(stream, /visible/);
      assert.match(
        stream,
        path === messages ? /event: message_stop/ : /event: response.completed/,
      );
      assert.doesNotMatch(stream, /private-metadata|synthetic-provider-secret/);
      assert.equal(incoming.length, 1);
      const request = incoming[0];
      assert.ok(request);
      assert.equal(
        request.headers.get('authorization'),
        'Bearer synthetic-provider-secret',
      );
      assert.equal(request.headers.has('x-api-key'), false);
      assert.equal(request.headers.has('x-gyblos-workspace'), false);
      const sent: unknown = await request.json();
      assert.ok(record(sent) && Array.isArray(sent.messages));
      assert.equal(sent.model, 'test');
    },
  );

  void test(
    path + ' propagates cancellation to the buyer and closes activity once',
    async (t) => {
      let stopped = 0;
      const f = await openGateway(
        t,
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n',
                  ),
                );
              },
              cancel() {
                stopped++;
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      );
      const actor = await f.join(306);
      const input = path === messages ? claude : codex;
      const response = await post(f, path, bearer(actor.secret), {
        ...input,
        stream: true,
      });
      assert.equal(response.status, 200);
      assert.ok(response.body);
      await response.body.cancel();
      assert.equal(stopped, 1);
      const { recent } = await asMap(await actor.consoleCall('summary'));
      assert.ok(Array.isArray(recent));
      assert.equal(recent.length, 1);
      assert.equal(recent[0]?.status, 'cancelled');
    },
  );
}
