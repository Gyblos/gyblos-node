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
import { asMap } from './support/gateway';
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
  const item = { ...response(22), time: Date.now() };
  assert.equal((await f.postEvents([item], token)).status, 400);
  const session = await f.signin(token);
  const push = (input: unknown) => f.postEvents([input], session, '7');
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

void test('client response rates require ten distinct streaming accounts even with many samples from one', async (t) => {
  const f = await journey(t);
  const env = { ...f.source, REPORTS_ENABLED: '1', ANALYTICS_ORIGIN: origin };
  const view = await operator();
  const visits = Array.from({ length: 10 }, () => crypto.randomUUID());
  for (const visit of visits) {
    const fact = {
      owner: crypto.randomUUID(),
      name: EVENT.VISIT,
      operation: visit,
      time,
      version: VERSION,
    };
    assert.ok(await receiveFacts(env, JSON.stringify([fact]), time));
    assert.ok(
      await receiveBrowser(
        env,
        JSON.stringify([response(null, 'complete', false)]),
        origin,
        true,
        time,
        visit,
      ),
    );
  }
  for (const [index, visit] of visits.entries()) {
    const data = await readDashboard(env, 'reader-42', cutoff);
    assert.ok(data?.period.client);
    assert.equal(data.period.client.streamed, null);
    assert.equal(data.period.client.observed, null);
    assert.equal(data.period.client.text, null);
    if (index <= 1) {
      const page = await view('/', async () => data);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /Responses completed with text/);
      assert.doesNotMatch(html, /NaN%|Streams that delivered text/);
      const invalid = {
        ...data,
        period: {
          ...data.period,
          client: { ...data.period.client, streamed: 1, observed: 1 },
        },
      };
      assert.equal((await view('/', async () => invalid)).status, 503);
    }
    const batch = Array.from({ length: index === 0 ? 10 : 1 }, () =>
      response(5),
    );
    assert.ok(
      await receiveBrowser(
        env,
        JSON.stringify(batch),
        origin,
        true,
        time,
        visit,
      ),
    );
  }
  const visible = await readDashboard(env, 'reader-42', cutoff);
  assert.equal(visible?.period.client?.streamed, 19);
  assert.equal(visible?.period.client?.observed, 19);
});

for (const signed of [false, true]) {
  void test(
    'a click belongs to the browser choice displayed in its tab, signed in ' +
      signed,
    async (t) => {
      const f = await journey(t);
      f.enable();
      const workspace = signed ? '7' : '';
      const open = async () => {
        const token = await f.visit();
        const cookie = signed ? await f.signin(token) : token;
        const row = await asMap(
          await f.request(
            '/api/console/analytics/consent',
            undefined,
            cookie,
            '',
            f.env.ORIGIN,
            workspace,
          ),
        );
        assert.equal(row.enabled, true);
        assert.equal(typeof row.revision, 'string');
        return { cookie, revision: String(row.revision) };
      };
      const previous = await open();
      const next = await open();
      assert.notEqual(previous.revision, next.revision);
      const send = (revision?: string) =>
        f.request(
          '/api/console/analytics/events',
          [
            {
              name: EVENT.LOGIN,
              id: crypto.randomUUID(),
              time: Date.now(),
              version: VERSION,
              properties: { provider: 'github' },
            },
          ],
          next.cookie,
          '',
          f.env.ORIGIN,
          workspace,
          revision,
        );
      assert.equal((await send(previous.revision)).status, 409);
      assert.equal((await send()).status, 409);
      const count = () =>
        f.dbAnalytics.prepare('SELECT count(*) n FROM analytics_intents').get()
          ?.n;
      assert.equal(count(), 0);
      assert.equal((await send(next.revision)).status, 200);
      assert.equal(count(), 1);
    },
  );
}
