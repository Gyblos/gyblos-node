import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  expire,
  forget,
  readDashboard,
  receiveBrowser,
  receiveFacts,
  recordLanding,
} from '@gyblos/analytics/app';
import { EVENT, parseLanding, VERSION } from '@gyblos/sdk-analytics';

import { operator } from './support/analytics-admin';
import { createSqliteCreditsD1 } from './support/free-credits-d1';
import { asMap } from './support/gateway';
import { journey } from './support/gateway-journey';

const day = 86_400_000;
const cutoff = Math.floor(Date.now() / day) * day;
const at = cutoff - day;
const origin = 'https://app.gyblos.com';
const site = 'https://gyblos.tech';
const one = () => ({
  version: 1,
  kind: 'view',
  view: crypto.randomUUID(),
  source: 'ai',
  referrer: 'github',
  campaign: 'launch-en',
  language: 'en',
});
function setup(t: TestContext) {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const env = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
    ANALYTICS_ORIGIN: origin,
    REPORTS_ENABLED: '1',
    LANDING_ORIGIN: site,
    LANDING_ENABLED: '1',
  };
  const send = (value: unknown, time = at) =>
    recordLanding(env, JSON.stringify(value), site, true, time);
  const show = async (input = one()) => {
    const ticket = await send(input);
    assert.equal(typeof ticket, 'string');
    return { view: input.view, ticket };
  };
  const click = (view: string) =>
    send({ kind: 'click', version: 1, view }, at + 50);
  const remove = (view: string) =>
    recordLanding(
      { ...env, LANDING_ENABLED: '0' },
      JSON.stringify({ version: 1, kind: 'withdraw', view }),
      site,
      false,
      at + 100,
    );
  const arrive = (ticket: unknown, visit: string | null, time = at + 100) =>
    receiveBrowser(
      env,
      JSON.stringify([
        {
          name: 'landing_arrived',
          version: VERSION,
          id: crypto.randomUUID(),
          time,
          properties: { ticket },
        },
      ]),
      origin,
      true,
      time,
      visit,
    );
  const read = async () => readDashboard(env, 'reader-01', cutoff);
  return { db, env, send, show, click, remove, arrive, read };
}

void test('landing v1 is a separate private, consented producer with an exact bounded catalog and no owner, URL or query fields', async (t) => {
  const f = setup(t);
  const event = one();
  const body = JSON.stringify(event);
  assert.deepEqual(parseLanding(body), event);
  for (const input of [
    { ...event, referrer: 'https://github.com/private' },
    { ...event, source: 'x-owner' },
    { ...event, campaign: 'mail-canary' },
    { ...event, language: 'account' },
    { ...event, version: 2 },
    { ...event, owner: event.view },
    { ...event, view: 'untrusted' },
    { ...event, kind: 'click' },
  ]) {
    assert.equal(await f.send(input), false);
  }
  assert.equal(await recordLanding(f.env, body, origin, true, at), false);
  assert.equal(await recordLanding(f.env, body, site, false, at), false);
  assert.equal(
    await recordLanding(
      { ...f.env, LANDING_ENABLED: '0' },
      body,
      site,
      true,
      at,
    ),
    false,
  );
  assert.equal(
    await recordLanding(
      {
        ...f.env,
        ANALYTICS_LIMITER: { limit: async () => ({ success: false }) },
      },
      body,
      site,
      true,
      at,
    ),
    false,
  );
  assert.equal(
    await recordLanding(f.env, ' '.repeat(1024) + body, site, true, at),
    false,
  );
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM analytics_landings').get()?.n,
    0,
  );
  const { ticket } = await f.show(event);
  assert.equal(await f.send(event), false);
  assert.equal(await f.arrive(ticket, null), false);
  const rows = f.db.raw.prepare('SELECT * FROM analytics_landings').all();
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(String(ticket)));
});
void test('single-use tickets expire after five minutes, accept reordered click delivery, never write raw intents and honor erasure', async (t) => {
  const f = setup(t);
  const { view, ticket } = await f.show();
  const visit = crypto.randomUUID();
  const row = () =>
    f.db.raw.prepare('SELECT * FROM analytics_landings WHERE id=?').get(view);
  assert.ok(await f.arrive(ticket, visit));
  assert.ok(await f.send({ kind: 'click', version: 1, view }, at + 200));
  await f.click(view);
  assert.equal(row()?.clicked, at + 200);
  await f.arrive(ticket, crypto.randomUUID());
  assert.equal(row()?.visit, visit);
  assert.equal(row()?.ticket, null);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM analytics_intents').get()?.n,
    0,
  );
  assert.ok(await forget(f.env, visit, at + 300));
  assert.equal(row(), undefined);
  const next = await f.show();
  await f.arrive(next.ticket, visit);
  await f.arrive(next.ticket, crypto.randomUUID(), at + 300000);
  assert.equal(
    f.db.raw.prepare('SELECT count(visit) n FROM analytics_landings').get()?.n,
    0,
  );
  await f.remove(next.view);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM analytics_landings').get()?.n,
    0,
  );
  const hidden = one();
  await f.remove(hidden.view);
  assert.equal(await f.send(hidden), false);
  await f.show();
  await expire(f.env, at + 30 * day);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM analytics_landings').get()?.n,
    0,
  );
});

void test('landing aggregates use distinct verified owners per dimension, only the first attributed touch and subsequent activation', async (t) => {
  const f = setup(t);
  const accounts = Array.from({ length: 11 }, () => crypto.randomUUID());
  for (const [index, owner] of accounts.entries()) {
    const input = { ...one(), source: index === 10 ? 'social' : 'ai' };
    const { view, ticket } = await f.show(input);
    const visit = crypto.randomUUID();
    await f.click(view);
    await f.arrive(ticket, visit);
    const fact = (
      name: string,
      delay: number,
      operation = crypto.randomUUID(),
    ) => ({ name, version: VERSION, owner, operation, time: at + delay });
    const facts = [
      fact(EVENT.VISIT, 120, visit),
      fact(EVENT.SESSION, 125),
      fact(EVENT.SIGNUP, 120),
      fact(EVENT.KEY, 150),
      fact(EVENT.EXTERNAL, index === 10 ? 1 : 250),
      fact(EVENT.PLAYED, 200),
    ];
    assert.ok(await receiveFacts(f.env, JSON.stringify(facts), at + 300));
    const again = await f.show({ ...one(), source: 'social' });
    const returning = crypto.randomUUID();
    await f.click(again.view);
    await f.arrive(again.ticket, returning, at + 400);
    assert.ok(
      await receiveFacts(
        f.env,
        JSON.stringify([fact(EVENT.VISIT, 420, returning)]),
        at + 450,
      ),
    );
  }
  const missed = await f.show();
  await f.click(missed.view);
  await f.show();
  const report = await f.read();
  assert.ok(report);
  const rows = report.period.landing;
  const total = rows.find((row) => row.dimension === 'all');
  assert.deepEqual(
    { ...total },
    {
      dimension: 'all',
      label: 'all',
      views: 24,
      clicked: 23,
      arrived: 22,
      accounts: 11,
      signed: 11,
      registered: 11,
      keys: 11,
      activated: 10,
    },
  );
  assert.equal(
    rows.find((row) => row.dimension === 'source' && row.label === 'social'),
    undefined,
  );
  assert.equal(
    rows.find((row) => row.dimension === 'source' && row.label === 'ai')
      ?.accounts,
    10,
  );
  assert.equal(
    rows.find((row) => row.dimension === 'campaign')?.label,
    'launch-en',
  );
  assert.equal(
    rows.find((row) => row.dimension === 'referrer')?.label,
    'github',
  );
  const view = await operator();
  const html = await (await view('/', async () => report)).text();
  assert.match(html, /Landing to console/);
  assert.match(html, /AI assistants/);
  assert.match(html, /Launch · English/);
  assert.doesNotMatch(html, /https:\/\/gyblos.tech|[0-9a-f]{8}-[0-9a-f]{4}-4/);
  const invalid = {
    ...report,
    period: { ...report.period, landing: [{ ...total, accounts: 9 }] },
  };
  assert.equal((await view('/', async () => invalid)).status, 503);
  const owner = accounts.at(-1);
  assert.ok(owner);
  await forget(f.env, owner, cutoff);
  assert.equal(
    (await f.read())?.period.landing.find((row) => row.dimension === 'all')
      ?.accounts,
    10,
  );
});

void test('a gateway binds arrival to its HttpOnly visit only, never to a client-supplied identity', async (t) => {
  const f = await journey(t);
  f.enable();
  Object.assign(f.source, { LANDING_ENABLED: '1', LANDING_ORIGIN: site });
  const note = one();
  const ticket = await recordLanding(
    f.source,
    JSON.stringify(note),
    site,
    true,
    Date.now(),
  );
  assert.equal(typeof ticket, 'string');
  const signal = {
    name: 'landing_arrived',
    version: VERSION,
    id: crypto.randomUUID(),
    time: Date.now(),
    properties: { ticket },
  };
  const post = (body: unknown, visit = '') =>
    f.request('/api/console/analytics/events', [body], visit);
  assert.equal((await post(signal)).status, 403);
  const visit = await f.visit();
  assert.equal(
    (
      await post(
        { ...signal, properties: { ticket, owner: crypto.randomUUID() } },
        visit,
      )
    ).status,
    400,
  );
  assert.equal((await post(signal, visit)).status, 200);
  const assigned = f.dbAnalytics
    .prepare('SELECT visit FROM analytics_landings')
    .get()?.visit;
  assert.ok(assigned);
  assert.equal(
    assigned,
    f.db.raw.prepare('SELECT visit FROM product_visits').get()?.visit,
  );
  const consent = '/api/console/analytics/consent';
  const { revision } = await asMap(await f.request(consent, undefined, visit));
  assert.equal(
    (await f.request(consent, { enabled: false, revision }, visit)).status,
    200,
  );
  await f.cron();
  assert.equal(
    f.dbAnalytics.prepare('SELECT count(*) n FROM analytics_landings').get()?.n,
    0,
  );
});

void test('disabling the website integration cannot discard unrelated console events in one batch', async (t) => {
  const f = setup(t);
  const { ticket } = await f.show();
  const events = [
    {
      name: EVENT.ARRIVAL,
      version: VERSION,
      id: crypto.randomUUID(),
      time: at,
      properties: { ticket },
    },
    {
      name: EVENT.LOGIN,
      version: VERSION,
      id: crypto.randomUUID(),
      time: at,
      properties: { provider: 'github' },
    },
  ];
  const result = await receiveBrowser(
    { ...f.env, LANDING_ENABLED: '0' },
    JSON.stringify(events),
    origin,
    true,
    at,
    crypto.randomUUID(),
  );
  assert.equal(result, true);
  assert.equal(
    f.db.raw.prepare('SELECT count(visit) n FROM analytics_landings').get()?.n,
    0,
  );
  assert.equal(
    f.db.raw.prepare('SELECT name FROM analytics_intents').get()?.name,
    EVENT.LOGIN,
  );
});
