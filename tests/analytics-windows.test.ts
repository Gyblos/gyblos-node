import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  readDashboard,
  receiveBrowser,
  receiveFacts,
} from '@gyblos/analytics/app';
import { ACTION, EVENT, VERSION, type Fact } from '@gyblos/sdk-analytics';

import { operator } from './support/analytics-admin';
import { createSqliteCreditsD1 } from './support/free-credits-d1';

const day = 86400000;
const now = Math.floor(Date.now() / day) * day;
const origin = 'https://console.example';
function database(t: TestContext) {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const env = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    REPORTS_ENABLED: '1',
    ANALYTICS_ORIGIN: origin,
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
  };
  const read = (days = 7) => readDashboard(env, 'reader-42', now, days);
  return { db, env, read };
}
type Environment = ReturnType<typeof database>['env'];
async function simulate(env: Environment, offset: number, count: number) {
  for (let i = 0; i < count; i++) {
    const owner = crypto.randomUUID();
    const visit = crypto.randomUUID();
    const time = now - offset * day + 100;
    const browser = (name: string, properties: object) => ({
      version: VERSION,
      id: crypto.randomUUID(),
      name,
      properties,
      time,
    });
    const intents = [
      browser(EVENT.ACTION, { surface: ACTION.VISIT }),
      browser(EVENT.LOGIN, { provider: 'github' }),
      browser(EVENT.LOGIN, { provider: 'github' }),
      browser(EVENT.COPY, { language: 'typescript' }),
    ];
    if (i < 9) intents.push(browser(EVENT.ACTION, { surface: ACTION.BASE }));
    assert.ok(
      await receiveBrowser(
        env,
        JSON.stringify(intents),
        origin,
        true,
        time,
        visit,
      ),
    );
    const fact = (
      name: Fact['name'],
      when = time,
      operation: string = crypto.randomUUID(),
    ) => ({ version: VERSION, name, owner, operation, time: when });
    const facts = [
      fact(EVENT.VISIT, time, visit),
      fact(EVENT.SIGNUP),
      fact(EVENT.SESSION),
      fact(EVENT.KEY, time + 2),
      fact(EVENT.PLAYED, time + 4),
      fact(EVENT.ORDER, time + 5),
      fact(EVENT.EXTERNAL, time + 7),
      fact(EVENT.EXTERNAL, time + day),
      fact(EVENT.CREDIT, time + day * 2),
      fact(EVENT.CREDIT, time + day * 3),
    ];
    assert.ok(await receiveFacts(env, JSON.stringify(facts), now + 4 * day));
    assert.ok(await receiveFacts(env, JSON.stringify(facts), now + 4 * day));
  }
}
void test('window comparisons deduplicate people, count consented visits and suppress small intent segments', async (t) => {
  const { env, read } = database(t);
  await simulate(env, 4, 10);
  await simulate(env, 11, 12);
  await simulate(env, 18, 13);
  const report = await read();
  assert.ok(report?.period);
  assert.deepEqual(
    { ...report.period.visits },
    { visits: 10, clicked: 10, linked: 10 },
  );
  assert.equal(report.loginClicks, 20);
  assert.equal(
    report.period.actions.find((row) => row.action === 'typescript')?.accounts,
    10,
  );
  assert.equal(
    report.period.actions.find((row) => row.action === ACTION.BASE),
    undefined,
  );
  assert.deepEqual(report.period.days, 7);
  assert.equal(
    report.period.previous.find((row) => row.stage === 'signup')?.people,
    12,
  );
  assert.equal(report.period.previousCore, 12);
  assert.equal(report.period.series.length, 2);
  assert.equal(report.period.series[0]?.accounts, 10);
  assert.equal(report.active?.core, 10);
  assert.equal(
    report.events.find((row) => row.stage === 'played')?.attempts,
    10,
  );
  assert.equal(
    report.events.find((row) => row.stage === 'ordered')?.people,
    10,
  );
  assert.equal(
    report.events.find((row) => row.stage === 'credited')?.people,
    10,
  );
  assert.equal(
    report.events.find((row) => row.stage === 'credited')?.attempts,
    20,
  );
  const fortnight = await read(14);
  assert.equal(fortnight?.period.days, 14);
  assert.equal(
    fortnight?.period.previous.find((row) => row.stage === 'signup')?.people,
    13,
  );
  assert.equal(fortnight?.period.visits?.visits, 22);
  assert.equal(fortnight?.active?.core, 10);
  assert.equal(
    fortnight?.events.find((row) => row.stage === 'external')?.people,
    22,
  );
  assert.doesNotMatch(
    JSON.stringify(fortnight),
    /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/,
  );
});
void test('many clicks by one account never satisfy ten-account privacy and arbitrary windows fail closed', async (t) => {
  const { env, db, read } = database(t);
  await simulate(env, 3, 9);
  const report = await read();
  assert.equal(report?.loginClicks, null);
  assert.equal(report?.period.visits, null);
  assert.deepEqual(report?.period.actions, []);
  assert.deepEqual(report?.period.series, []);
  for (const value of [0, 1, 7.5, 21, 28, 30, 1000])
    assert.equal(await read(value), null);
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_reads').get()?.n,
    1,
  );
});

void test('the private dashboard accepts only enumerated filters and distinguishes current, previous and missing values', async (t) => {
  const { env, read } = database(t);
  await simulate(env, 4, 10);
  await simulate(env, 11, 12);
  await simulate(env, 18, 13);
  const view = await operator();
  let reads = 0;
  const source = async (days: number) => {
    reads++;
    return read(days);
  };
  for (const path of [
    '/?days=9',
    '/?days=7&days=14',
    '/?provider=private-model',
    '/?owner=x',
    '/?days=14&provider=openai&provider=all',
  ])
    assert.equal((await view(path, source)).status, 404);
  assert.equal(reads, 0);
  const provider = (name: string) => ({
    provider: name,
    accounts: 11,
    requests: 12,
    successes: 11,
    errors: 1,
    interrupted: 0,
    cancelled: 0,
    models: 2,
    sellers: 0,
  });
  const gateway = async (days: number) => ({
    asOf: Date.now(),
    days,
    money: null,
    keys: null,
    routes: [provider('openai'), provider('anthropic')],
  });
  const res = await view('/?days=14&provider=openai', source, gateway);
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const phrase of [
    '14 complete',
    'Previous period',
    'Daily API developers',
    'TypeScript example',
    '22 of 22',
    'aria-current="true"',
    '<td',
    '>openai</td>',
  ])
    assert.ok(html.includes(phrase), phrase);
  assert.doesNotMatch(html, />anthropic<\/td>|analytics-test|reader-12/);
  assert.match(html, /href="[^"]*days=7/);
  assert.ok(!html.includes('<script'));
  const report = await read(7);
  assert.ok(report);
  for (const period of [
    {
      ...report.period,
      actions: [{ action: 'private', attempts: 100, accounts: 9 }],
    },
    { ...report.period, series: [{ day: now, accounts: 10 }] },
    { ...report.period, visits: { visits: 11, clicked: 42, linked: 10 } },
  ]) {
    const source = async () => ({ ...report, period });
    assert.equal((await view('/', source)).status, 503);
  }
  assert.equal((await view('/?days=14', async () => report)).status, 503);
});
