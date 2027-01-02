import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createGateway } from '@gyblos/gateway/edge';
import { performanceReport } from '@gyblos/gateway/performance';

import { asMap, sampleChat } from './support/gateway';
import { paidReply } from './support/gateway-managed';
import { openGateway } from './support/gateway-open';

void test('shared Chat, Messages and Responses preserve per-key timing, zero, unknown and positive cache reads', async (t) => {
  const f = await openGateway(t);
  const alice = await f.join(471, 3);
  const bob = await f.join(472);
  const tasks: Promise<unknown>[] = [];
  const caches = [0, undefined, 3];
  const app = createGateway({
    metrics: { now: Date.now, waitUntil: (task) => tasks.push(task) },
    bridge: async (actor) => {
      assert.equal(actor.id, f.slot.id);
      const cached = caches.shift();
      const { usage, choices } = paidReply();
      return Response.json({
        choices,
        usage: {
          ...usage,
          ...(cached !== undefined && {
            prompt_tokens_details: { cached_tokens: cached },
          }),
        },
      });
    },
    upstream: async () => assert.fail(),
  });
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  const call = (path: string, body: unknown) =>
    app.request(
      f.env.API_ORIGIN + '/v1/' + path,
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          authorization: 'Bearer ' + alice.secret,
          'content-type': 'application/json',
        },
      },
      f.env,
    );
  const ids = [];
  for (const [path, body] of [
    ['chat/completions', sampleChat],
    ['messages', { ...sampleChat, max_tokens: 100 }],
    ['responses', { model: sampleChat.model, input: 'synthetic' }],
  ] as const) {
    const response = await call(path, body);
    assert.equal(response.status, 200);
    ids.push(response.headers.get('x-request-id'));
  }
  const rejected = await call('messages', {});
  assert.equal(rejected.status, 400);
  assert.equal((await asMap(rejected)).type, 'error');
  assert.equal((await call('chat/completions', sampleChat)).status, 429);
  await Promise.all(tasks);
  assert.equal(new Set(ids).size, 3);
  assert.equal(caches.length, 0);
  const row = f.db.raw.prepare(
    'SELECT r.cached_input, t.cached, t.finalized, t.streamed FROM requests r JOIN inference_timings t ON r.id=t.id WHERE r.id=? AND r.key_id=?',
  );
  for (const [index, expected] of [0, null, 3].entries()) {
    assert.deepEqual(
      { ...row.get(ids[index] ?? '', alice.keyId) },
      {
        cached_input: expected,
        cached: expected,
        finalized: 1,
        streamed: 0,
      },
    );
  }
  const summary = await asMap(await alice.consoleCall('summary'));
  const report = performanceReport.parse(summary.performance);
  assert.equal(report.overall.total, 3);
  assert.equal(report.overall.success, 3);
  assert.equal(report.overall.cached, 3);
  assert.deepEqual(report.access.map(({ code }) => code).sort(), [400, 429]);
  const other = await asMap(await bob.consoleCall('summary'));
  assert.equal(performanceReport.parse(other.performance).overall.total, 0);
});
