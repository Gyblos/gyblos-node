import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  forget,
  readDashboard,
  receiveBrowser,
  receiveFacts,
} from '@gyblos/analytics/app';
import { EVENT, VERSION } from '@gyblos/sdk-analytics';

import { operator } from './support/analytics-admin';
import { createSqliteCreditsD1 } from './support/free-credits-d1';
import { journey } from './support/gateway-journey';

const day = 86_400_000;
const cutoff = Math.floor(Date.now() / day) * day;
const time = cutoff - day;
const origin = 'https://console.example';
function response(
  firstTextMs: number | null,
  outcome = 'complete',
  streamed = true,
) {
  return {
    name: EVENT.RESPONSE,
    id: crypto.randomUUID(),
    version: VERSION,
    time,
    properties: { streamed, outcome, firstTextMs, durationMs: 1000 },
  };
}
void test('client percentiles use only valid linked complete streams, include zero and suppress small timing samples separately', async (t) => {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const env = {
    ANALYTICS_DB: db,
    ANALYTICS_ORIGIN: origin,
    ANALYTICS_ENABLED: '1',
    REPORTS_ENABLED: '1',
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
  };
  const read = () => readDashboard(env, 'reader-42', cutoff);
  const visits = Array.from({ length: 11 }, () => crypto.randomUUID());
  for (const [i, visit] of visits.entries()) {
    const owner = crypto.randomUUID();
    const fact = {
      owner,
      name: EVENT.VISIT,
      operation: visit,
      time,
      version: VERSION,
    };
    assert.ok(await receiveFacts(env, JSON.stringify([fact]), time));
    const events = [
      response(999, 'cancelled'),
      response(null, 'empty'),
      response(750, 'interrupted'),
      response(null, 'failed'),
      response(null, 'complete', false),
    ];
    if (i < 10) for (let j = 0; j < 10; j++) events.push(response(i * 10 + j));
    for (let replay = 0; replay < 2; replay++)
      assert.ok(
        await receiveBrowser(
          env,
          JSON.stringify(events),
          origin,
          true,
          time,
          visit,
        ),
      );
  }
  const guest = crypto.randomUUID();
  assert.ok(
    await receiveBrowser(
      env,
      JSON.stringify([response(900)]),
      origin,
      true,
      time,
      guest,
    ),
  );
  const result = await read();
  assert.ok(result);
  const summary = result.period.client;
  assert.ok(summary);
  assert.deepEqual(
    { ...summary },
    {
      accounts: 11,
      samples: 155,
      streamed: 144,
      observed: 122,
      completed: 111,
      cancelled: 11,
      interrupted: 11,
      failed: 11,
      empty: 11,
      text: { accounts: 10, samples: 100, p50: 49, p90: 89, p95: 94, p99: 98 },
    },
  );
  assert.deepEqual(result.period.actions, []);
  const view = await operator();
  const page = await view('/', async () => result);
  const html = await page.text();
  assert.match(html, /Playground client timing/);
  assert.match(html, /94 ms/);
  assert.ok(
    html.includes('\n[data-slot=table-container]{container-type:inline-size}'),
  );
  assert.match(html, /data-heading="Timing"[^>]*>First text</);
  assert.match(html, /data-heading="Completed streams"[^>]*>100</);
  assert.doesNotMatch(html, /playground_response|[0-9a-f]{8}-[0-9a-f]{4}-4/);
  const invalid = {
    ...result,
    period: {
      ...result.period,
      client: { ...summary, text: { ...summary.text, p50: 999 } },
    },
  };
  assert.equal((await view('/', async () => invalid)).status, 503);
  assert.ok(await forget(env, visits[0], cutoff));
  assert.equal((await read())?.period.client?.text, null);
  assert.ok(await forget(env, visits[1], cutoff));
  assert.equal((await read())?.period.client, null);
});
void test('only a consenting authenticated console can report client timings and a browser cannot submit server billing evidence', async (t) => {
  const f = await journey(t);
  f.enable();
  const token = await f.visit();
  const path = '/api/console/analytics/events';
  const item = { ...response(22), time: Date.now() };
  assert.equal((await f.request(path, [item], token)).status, 400);
  const session = await f.signin(token);
  const push = (input: unknown) =>
    f.request(path, [input], session, '', f.env.ORIGIN, '7');
  assert.equal((await push(item)).status, 200);
  assert.equal(
    (await push({ ...item, properties: { ...item.properties, amount: 1 } }))
      .status,
    400,
  );
  assert.equal(
    (
      await push({
        ...item,
        properties: { ...item.properties, completion: 'private' },
      })
    ).status,
    400,
  );
  assert.equal(f.facts().length, 0);
  assert.equal(
    f.dbAnalytics.prepare('SELECT count(*) n FROM analytics_intents').get()?.n,
    1,
  );
});
