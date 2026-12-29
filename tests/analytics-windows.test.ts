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
void test('the ordered onboarding path follows one mature group and suppresses small steps and out-of-order purchases', async (t) => {
  const { env, read, db } = database(t);
  await simulate(env, 4, 15);
  assert.equal((await read())?.period.path, null);
  await simulate(env, 12, 14);
  const path = (await read())?.period.path;
  assert.deepEqual(
    { ...path },
    {
      visits: 14,
      clicked: 14,
      verified: 14,
      signed: 14,
      registered: 14,
      keys: 14,
      external: 14,
      returned: 14,
      paid: 14,
      repeated: 14,
    },
  );
  db.raw
    .prepare(
      'UPDATE analytics_facts SET occurred=? WHERE name=? AND owner IN (SELECT owner FROM analytics_facts WHERE name=? AND occurred<? LIMIT 2)',
    )
    .run(now - 12 * day + 1, EVENT.CREDIT, EVENT.SIGNUP, now - 7 * day);
  db.raw
    .prepare(
      'DELETE FROM analytics_facts WHERE name=? AND owner IN (SELECT owner FROM analytics_facts WHERE name=? AND occurred<? AND owner NOT IN (SELECT owner FROM analytics_facts WHERE name=? AND occurred=?) LIMIT 1)',
    )
    .run(
      EVENT.KEY,
      EVENT.SIGNUP,
      now - 7 * day,
      EVENT.CREDIT,
      now - 12 * day + 1,
    );
  const partial = await read();
  assert.deepEqual(
    { ...partial?.period.path },
    {
      visits: 14,
      clicked: 14,
      verified: 14,
      signed: 14,
      registered: 14,
      keys: 13,
      external: 13,
      returned: 13,
      paid: 11,
      repeated: 11,
    },
  );
  const view = await operator();
  const html = await (await view('/', async () => partial)).text();
  assert.match(html, /Ordered onboarding/);
  assert.match(html, /First credited top-up/);
  assert.match(html, /11 of 13/);
  db.raw
    .prepare('DELETE FROM analytics_facts WHERE name=? AND occurred>=?')
    .run(EVENT.CREDIT, now - 9 * day);
  assert.equal((await read())?.period.path?.repeated, null);
  assert.equal((await read())?.period.path?.paid, 11);
  db.raw
    .prepare('DELETE FROM analytics_facts WHERE name=?')
    .run(EVENT.EXTERNAL);
  assert.equal((await read())?.period.path?.external, null);
  assert.equal((await read())?.period.path?.paid, null);
});
void test('returning browsers affect click-through by visit but count only once in the new-account path', async (t) => {
  const { env, read, db } = database(t);
  await simulate(env, 10, 12);
  const time = now - 10 * day + 1000;
  const visit = crypto.randomUUID();
  const owner = db.raw
    .prepare('SELECT owner FROM analytics_facts LIMIT 1')
    .get()?.owner;
  assert.ok(typeof owner === 'string');
  const inputs = [
    { name: EVENT.ACTION, properties: { surface: ACTION.VISIT } },
    { name: EVENT.LOGIN, properties: { provider: 'github' } },
  ];
  assert.ok(
    await receiveBrowser(
      env,
      JSON.stringify(
        inputs.map((item) => ({
          ...item,
          id: crypto.randomUUID(),
          version: VERSION,
          time,
        })),
      ),
      origin,
      true,
      time,
      visit,
    ),
  );
  const facts = [
    { name: EVENT.VISIT, operation: visit },
    { name: EVENT.SESSION, operation: crypto.randomUUID() },
  ];
  assert.ok(
    await receiveFacts(
      env,
      JSON.stringify(
        facts.map((item) => ({ ...item, version: VERSION, owner, time })),
      ),
      time,
    ),
  );
  const data = (await read())?.period.path;
  assert.equal(data?.visits, 13);
  assert.equal(data?.verified, 13);
  assert.equal(data?.signed, 12);
  assert.equal(data?.registered, 12);
});

void test('a visit linked after the window cannot unlock suppressed visits or actions in a closed period', async (t) => {
  const { env, db, read } = database(t);
  await simulate(env, 4, 10);
  db.raw
    .prepare(
      'UPDATE analytics_facts SET occurred=? WHERE operation=(SELECT operation FROM analytics_facts WHERE name=? LIMIT 1)',
    )
    .run(now, EVENT.VISIT);
  const data = await read();
  assert.equal(data?.period.visits, null);
  assert.equal(data?.loginClicks, null);
  assert.deepEqual(data?.period.actions, []);
  const next = await readDashboard(env, 'reader-42', now + day);
  assert.equal(next?.period.visits?.linked, 10);
  assert.equal(
    next?.period.actions.find((row) => row.action === 'typescript')?.accounts,
    10,
  );
});
