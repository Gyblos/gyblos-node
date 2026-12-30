import assert from 'node:assert/strict';
import test from 'node:test';

import { performanceReport } from '@gyblos/gateway/performance';
import { OutputClock, StreamMeter } from '@gyblos/gateway/usage';

import { asMap, sampleChat, setupConsole } from './support/gateway';

void test('cancelling an admitted stream before provider headers counts once before output and excludes buffered calls', async (t) => {
  const tasks: Promise<unknown>[] = [];
  let controller = new AbortController();
  const f = await setupConsole({
    metrics: { now: Date.now, waitUntil: (task) => tasks.push(task) },
    bridge: async (account, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      if (command === 'poll') return Response.json({ accountId: account.id });
      if (command === 'models') return Response.json({ models: [] });
      controller.abort();
      throw Error('before headers');
    },
  });
  t.after(() => f.db.raw.close());
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  const cookie = await f.session();
  for (const stream of [true, false]) {
    controller = new AbortController();
    const reply = await f.app.request(
      f.env.ORIGIN + '/api/console/chat',
      {
        method: 'POST',
        body: JSON.stringify({ ...sampleChat, stream }),
        signal: controller.signal,
        headers: {
          cookie,
          origin: f.env.ORIGIN,
          'content-type': 'application/json',
          'x-gyblos-console': '1',
          'x-gyblos-workspace': '7',
        },
      },
      f.env,
    );
    assert.equal(reply.ok, false);
  }
  await Promise.all(tasks);
  const summary = await asMap(
    await f.request('/api/console/summary', undefined, cookie),
  );
  const { overall } = performanceReport.parse(summary.performance);
  assert.equal(overall.cancelled, 2);
  assert.equal(overall.beforeOutput, 1);
  assert.equal(overall.cancelledFirst.eligible, 1);
  assert.equal(overall.cancelledFirst.samples, 0);
});
void test('a later usage frame without details never erases reasoning evidence for the text rate', () => {
  const frame = (delta: unknown) =>
    'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
  const trailer =
    'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":11,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens_details":{"reasoning_tokens":2}}}\n\n';
  const done = 'data: [DONE]\n\n';
  for (const tokens of [2, 30]) {
    let time = 0;
    const clock = new OutputClock(() => time);
    const meter = new StreamMeter(clock);
    meter.add(frame({ content: 'first' }));
    time = 200;
    meter.add(frame({ content: 'last' }));
    meter.add(
      trailer.replace('"reasoning_tokens":2', '"reasoning_tokens":' + tokens),
    );
    meter.add(
      'data: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":11}}\n\n' +
        done,
    );
    assert.equal(meter.tokens?.cachedInputTokens, 3);
    assert.equal(clock.values(meter.tokens).cached, 3);
    assert.equal(
      clock.values(meter.tokens).reasoningTokens,
      tokens === 2 ? 2 : null,
    );
    assert.equal(clock.values(meter.tokens).tps, null);
  }
});

void test('cached usage survives only omitted detail on matching stream totals and an explicit zero wins', () => {
  for (const [output, cache, expected] of [
    [10, undefined, null],
    [11, 0, 0],
    [11, 9, null],
  ] as const) {
    const clock = new OutputClock(() => 1);
    const meter = new StreamMeter(clock);
    for (const [completion_tokens, cached_tokens] of [
      [11, 3],
      [output, cache],
    ]) {
      const usage = {
        prompt_tokens: 8,
        completion_tokens,
        ...(cached_tokens !== undefined && {
          prompt_tokens_details: { cached_tokens },
        }),
      };
      meter.add('data: ' + JSON.stringify({ choices: [], usage }) + '\n\n');
    }
    assert.equal(meter.tokens?.cachedInputTokens ?? null, expected);
    assert.equal(clock.values(meter.tokens).cached, expected);
  }
});
