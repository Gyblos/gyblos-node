import assert from 'node:assert/strict';
import test from 'node:test';

import { asMap, sampleChat, setupConsole } from './support/gateway';

function response(parts: string[]) {
  return new Response(
    new ReadableStream({
      start(out) {
        for (const fragment of parts)
          out.enqueue(new TextEncoder().encode(fragment));
        out.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
async function playground(upstream: (request: Request) => Promise<Response>) {
  const { db, request, session } = await setupConsole({ upstream });
  const cookie = await session();
  const save = await request(
    '/api/console/connections',
    { provider: 'openai', model: 'test', secret: 'synthetic-provider-secret' },
    cookie,
  );
  assert.equal(save.status, 200);
  return {
    close: () => db.raw.close(),
    chat: () =>
      request(
        '/api/console/chat',
        { ...sampleChat, model: 'openai/test', stream: true },
        cookie,
      ),
    usage: async () =>
      asMap(await request('/api/console/summary', undefined, cookie)),
    summary: async () => {
      const stats = await asMap(
        await request('/api/console/summary', undefined, cookie),
      );
      assert.ok(Array.isArray(stats.recent));
      return stats.recent[0];
    },
  };
}
const message = 'data: {"choices":[{"delta":{"content":"kept"}}]}\r\n\r\n';
void test('a split provider error cannot expose diagnostic data or lose a completed delta that shares its chunk', async (t) => {
  const sample = await playground(async () =>
    response([
      message + 'data: {"error":{"message":"private-canary',
      ' secret"}}\n\ndata: [DONE]\n\n',
    ]),
  );
  t.after(sample.close);
  const result = await (await sample.chat()).text();
  assert.match(result, /kept/);
  assert.doesNotMatch(result, /private-canary|secret|\[DONE\]/);
  assert.match(result, /upstream_interrupted/);
  const row = await sample.summary();
  assert.equal(row.status, 'interrupted');
  assert.equal(row.output, null);
  assert.equal(typeof row.ttft, 'number');
  assert.equal(row.code, 200);
  const stats = await sample.usage();
  for (const rows of [stats.days, stats.byKey, stats.byModel]) {
    assert.ok(Array.isArray(rows));
    assert.equal(rows[0].success, 0);
    assert.equal(rows[0].total, 1);
    assert.equal(rows[0].ttft, null);
    assert.equal(rows[0].latency, null);
  }
});
void test('streams only release complete data frames and finish exactly once, including the usage trailer', async (t) => {
  const sample = await playground(async () =>
    response([
      ': private-canary\n\n',
      message.slice(0, 6),
      message.slice(6),
      'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":1}}\n',
      '\ndata: [DONE]\n\n',
      'data: private-canary\n\n',
    ]),
  );
  t.after(sample.close);
  const result = await (await sample.chat()).text();
  assert.match(result, /kept/);
  assert.doesNotMatch(result, /private-canary|upstream_interrupted/);
  assert.equal(result.split('[DONE]').length, 2);
  const row = await sample.summary();
  assert.equal(row.status, 'ok');
  assert.equal(row.input, 8);
  assert.equal(row.output, 1);
});
void test('a provider redirect is never followed, returned to the browser or retried', async (t) => {
  let requests = 0;
  const sample = await playground(async (req) => {
    requests++;
    assert.equal(req.redirect, 'manual');
    return Response.redirect('https://example.com/private-canary', 307);
  });
  t.after(sample.close);
  const answer = await sample.chat();
  assert.equal(answer.status, 502);
  assert.equal(answer.headers.get('location'), null);
  assert.doesNotMatch(await answer.text(), /private-canary/);
  assert.equal(requests, 1);
  assert.equal((await sample.summary()).status, 'error');
});
void test('closing the reader cancels the provider request and records a cancelled chat', async (t) => {
  let closed = false;
  const sample = await playground(
    async () =>
      new Response(
        new ReadableStream({
          start(out) {
            out.enqueue(new TextEncoder().encode(message));
          },
          cancel() {
            closed = true;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  t.after(sample.close);
  const res = await sample.chat();
  const input = res.body?.getReader();
  assert.ok(input);
  assert.equal((await input.read()).done, false);
  await input.cancel();
  assert.equal(closed, true);
  assert.equal((await sample.summary()).status, 'cancelled');
});
