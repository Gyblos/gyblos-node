import assert from 'node:assert/strict';
import test from 'node:test';

import { expire, receiveFacts, refresh } from '@gyblos/analytics/app';
import { ACTION, createBrowser, EVENT } from '@gyblos/sdk-analytics';

import { asMap, sampleChat } from './support/gateway';
import { order, topupPath, withCard } from './support/gateway-credits';
import { journey as fixture } from './support/gateway-journey';

const consent = '/api/console/analytics/consent';
const events = '/api/console/analytics/events';
const keys = '/api/console/keys';
const day = 86400000;
const chat = '/v1/chat/completions';
const product = { name: 'private-key-canary', limit: 40, external: false };
const settings = { enabled: true };
void test('gateway defaults closed and rejects forged consent, over-limit, cross-origin and trusted events', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request(consent, settings)).status, 404);
  assert.equal((await f.request(events, [])).status, 404);
  f.enable();
  assert.equal(
    (await f.request(consent, settings, '', '', 'https://unrelated.example'))
      .status,
    403,
  );
  assert.equal(
    (await f.request(consent, { enabled: true, owner: 'canary' })).status,
    400,
  );
  assert.equal((await f.request(events, [])).status, 403);
  const visitor = await f.visit();
  const fake = {
    name: EVENT.CREDIT,
    id: crypto.randomUUID(),
    time: Date.now(),
    version: 1,
    properties: { surface: 'visit' },
  };
  assert.equal((await f.request(events, [fake], visitor)).status, 400);
  assert.equal(
    (await f.request(events, ['x'.repeat(17000)], visitor)).status,
    413,
  );
  Object.assign(f.env, {
    ANALYTICS_LIMITER: { limit: async () => ({ success: false }) },
  });
  assert.equal((await f.request(events, [fake], visitor)).status, 429);
  assert.deepEqual(f.facts(), []);
});
void test('SDK through signed-in gateway and two D1 stores counts one visitor, two clicks, two sessions and one committed key lifecycle', async (t) => {
  const f = await fixture(t);
  f.enable();
  const visitor = await f.visit();
  const ui = createBrowser({
    consent: () => true,
    id: () => crypto.randomUUID(),
    now: Date.now,
    send: async (body) =>
      (await f.request(events, JSON.parse(body), visitor)).ok,
  });
  ui.track(EVENT.ACTION, { surface: ACTION.VISIT });
  ui.track(EVENT.LOGIN, { provider: 'github' });
  ui.track(EVENT.LOGIN, { provider: 'github' });
  await ui.flush();
  assert.equal(
    f.dbAnalytics
      .prepare('SELECT count(DISTINCT visit) n FROM analytics_intents')
      .get()?.n,
    1,
  );
  assert.equal(
    f.dbAnalytics
      .prepare('SELECT count(*) n FROM analytics_intents WHERE name=?')
      .get(EVENT.LOGIN)?.n,
    2,
  );
  const session = await f.signin(visitor);
  const request = (path: string, body: unknown) =>
    f.request(path, body, session, '', f.env.ORIGIN, '7');
  f.db.raw.exec(
    "CREATE TRIGGER unavailable BEFORE INSERT ON key_policy BEGIN SELECT RAISE(ABORT,'synthetic'); END",
  );
  assert.equal((await request(keys, product)).status, 500);
  f.db.raw.exec('DROP TRIGGER unavailable');
  const key = await asMap(await request(keys, product));
  assert.ok(typeof key.secret === 'string');
  assert.equal((await request('/api/console/chat', sampleChat)).status, 200);
  assert.equal((await f.request(chat, {}, '', key.secret)).status, 400);
  assert.equal((await f.request(chat, sampleChat, '', key.secret)).status, 200);
  assert.equal((await request(keys + '/revoke', { id: key.id })).status, 200);
  assert.equal((await request(keys + '/revoke', { id: key.id })).status, 404);
  await f.signin(visitor);
  f.lose(true);
  await f.cron();
  f.lose(false);
  await f.cron();
  await f.cron();
  assert.deepEqual(
    f
      .facts()
      .map((row) => row.name)
      .sort(),
    [
      EVENT.VISIT,
      EVENT.SIGNUP,
      EVENT.SESSION,
      EVENT.SESSION,
      EVENT.KEY,
      EVENT.REVOKED,
      EVENT.EXTERNAL,
      EVENT.PLAYED,
    ].sort(),
  );
  assert.equal(new Set(f.facts().map((row) => row.owner)).size, 1);
  assert.equal(
    f.facts().find((row) => row.name === EVENT.VISIT)?.operation,
    f.dbAnalytics.prepare('SELECT visit FROM analytics_intents LIMIT 1').get()
      ?.visit,
  );
  assert.ok(!f.envelopes.join('').includes(visitor.split('=')[1] ?? ''));

  assert.ok(!f.envelopes.join('').includes(key.secret));
  assert.ok(!f.envelopes.join('').includes(String(key.id)));
  assert.ok(!f.envelopes.join('').includes('canary'));
  const now = Date.now();
  await refresh(f.source, now + day * 40);
  assert.equal(
    f.dbAnalytics.prepare('SELECT activated FROM analytics_cohorts').get()
      ?.activated,
    1,
  );
  await expire(f.source, now + day * 40);
  assert.equal(f.facts().length, 0);
});
void test('withdrawal during an outage suppresses future sends, scrubs linked data and prevents late replay', async (t) => {
  const f = await fixture(t);
  f.enable();
  const visitor = await f.visit();
  const session = await f.signin(visitor);
  await f.cron();
  assert.ok(f.facts().length >= 2);
  const old = f.envelopes[0];
  assert.ok(old);
  f.setOutage(true);
  assert.equal(
    (
      await f.request(
        consent,
        { enabled: false },
        session,
        '',
        f.env.ORIGIN,
        '7',
      )
    ).status,
    200,
  );
  await f.cron();
  assert.equal((await f.request(events, [], visitor)).status, 403);
  f.setOutage(false);
  Object.assign(f.env, { PRODUCT_ANALYTICS: '0' });
  await f.cron();
  assert.equal(f.facts().length, 0);
  assert.equal(await receiveFacts(f.source, old, Date.now()), false);
  assert.equal(
    f.dbAnalytics.prepare('SELECT count(*) n FROM analytics_accounts').get()?.n,
    0,
  );
});
void test('unconsented accounts and ineligible workspaces never generate product facts', async (t) => {
  const f = await fixture(t);
  f.enable();
  await f.session();
  const visitor = await f.visit();
  await f.signin(visitor, 'guest');
  await f.cron();
  assert.deepEqual(f.facts(), []);
  assert.equal(f.envelopes.length, 0);
});

void test('a replayed card confirmation counts one credit and a pending order counts none', async (t) => {
  const f = await fixture(t);
  const card = await withCard(t);
  f.enable(card.env);
  const after = Date.now();
  assert.equal(
    (await card.request(consent, { ...settings, account: true }, card.cookie))
      .status,
    200,
  );
  const intent = order();
  assert.equal(
    (await card.request(topupPath, intent, card.cookie)).status,
    200,
  );
  await f.cron(card.env);
  assert.equal(f.facts().filter((row) => row.name === EVENT.ORDER).length, 1);
  assert.equal(f.facts().filter((row) => row.name === EVENT.CREDIT).length, 0);
  card.markPaid();
  for (let i = 0; i < 2; i++) assert.equal((await card.webhook()).status, 200);
  await f.cron(card.env);
  assert.equal(f.facts().filter((row) => row.name === EVENT.CREDIT).length, 1);
  assert.ok(f.facts().every((row) => Number(row.occurred) >= after));
  assert.ok(!f.envelopes.join('').includes(intent.id));
  assert.ok(!f.envelopes.join('').includes(card.checkout.id));
});
void test('the reconciler drains a burst fairly across facts and retries the original operations after an outage', async (t) => {
  const f = await fixture(t);
  f.enable();
  await f.signin(await f.visit());
  const at = Date.now();
  const add = f.db.raw.prepare(
    "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT ?,owner,'app','test','hidden','ok',?,1 FROM product_members",
  );
  for (let i = 0; i < 65; i++) add.run(String(i), at);
  f.setOutage(true);
  await f.cron();
  f.setOutage(false);
  await f.cron();
  assert.equal(
    f.facts().filter((row) => row.name === EVENT.EXTERNAL).length,
    65,
  );
  await f.cron();
  const completed = f.facts().filter((row) => row.name === EVENT.EXTERNAL);
  assert.equal(completed.length, 65);
  assert.ok(completed.every((row) => row.occurred === at + 1));
});
void test('an invalid eligibility list fails closed and GPC still lets an owner inspect and withdraw consent', async (t) => {
  const f = await fixture(t);
  f.enable();
  Object.assign(f.env, { ANALYTICS_ACCOUNTS: '{invalid' });
  assert.equal((await f.request(consent, settings)).status, 404);
  f.enable();
  const session = await f.signin(await f.visit());
  const headers = {
    origin: f.env.ORIGIN,
    'content-type': 'application/json',
    'sec-gpc': '1',
    'x-gyblos-console': '1',
    'x-gyblos-workspace': '7',
    cookie: session,
  };
  const get = () => f.app.request(f.env.ORIGIN + consent, { headers }, f.env);
  const set = (enabled: boolean) =>
    f.app.request(
      f.env.ORIGIN + consent,
      { headers, method: 'POST', body: JSON.stringify({ enabled }) },
      f.env,
    );
  assert.equal((await set(true)).status, 403);
  assert.equal((await asMap(await get())).account, true);
  assert.equal((await set(false)).status, 200);
  assert.equal((await asMap(await get())).account, false);
});
void test('account withdrawal reaches recent clicks even when the originating browser cookie has expired', async (t) => {
  const f = await fixture(t);
  f.enable();
  const visitor = await f.visit();
  const session = await f.signin(visitor);
  const reply = await f.request(
    events,
    [
      {
        name: EVENT.TOPUP,
        id: crypto.randomUUID(),
        time: Date.now(),
        version: 1,
        properties: { surface: 'balance' },
      },
    ],
    session,
    '',
    f.env.ORIGIN,
    '7',
  );
  assert.equal(reply.status, 200);
  f.db.raw
    .prepare('UPDATE product_visits SET started=?')
    .run(Date.now() - 31 * day);
  await f.cron();
  const count = () =>
    f.dbAnalytics.prepare('SELECT count(*) n FROM analytics_intents').get()?.n;
  assert.equal(count(), 1);
  assert.equal(
    (
      await f.request(
        consent,
        { enabled: false },
        session,
        '',
        f.env.ORIGIN,
        '7',
      )
    ).status,
    200,
  );
  await f.cron();
  assert.equal(count(), 0);
});

void test('withdrawal remains available after disabling the opt-in flag and during a pause in event delivery', async (t) => {
  const f = await fixture(t);
  f.enable();
  const session = await f.signin(await f.visit());
  const account = (path: string, body?: unknown) =>
    f.request(path, body, session, '', f.env.ORIGIN, '7');
  Object.assign(f.env, { PRODUCT_ANALYTICS: '0' });
  const state = await asMap(await account(consent));
  assert.equal(state.allowed, false);
  assert.equal(state.account, true);
  assert.equal(
    (await account(consent, { ...settings, account: true })).status,
    404,
  );
  assert.equal((await account(consent, { enabled: false })).status, 200);
  assert.equal((await asMap(await account(consent))).account, false);
});
void test('unmatched ledger rows and a request started before consent do not become conversion events', async (t) => {
  const f = await fixture(t);
  f.enable();
  await f.signin(await f.visit());
  f.db.raw.exec(
    "INSERT INTO credit_ledger(operation,owner,kind,ref,proof,amount,available,held,created) SELECT 'topup/x',owner,'topup','x','evidence',1000,1000,0,since FROM product_members",
  );
  f.db.raw.exec(
    "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'last',owner,'app','test','masked','ok',since-1,1 FROM product_members",
  );
  await f.cron();
  assert.equal(
    f
      .facts()
      .filter((row) => row.name === EVENT.CREDIT || row.name === EVENT.EXTERNAL)
      .length,
    0,
  );
});

void test('a conversion needs a positive posted amount, a nonempty proof and an existing order at posting time', async (t) => {
  const f = await fixture(t);
  f.enable();
  await f.signin(await f.visit());
  const order = f.db.raw.prepare(
    "INSERT INTO credit_orders(id,owner,method,cents,created) SELECT ?,owner,'usdc',?,since+? FROM product_members",
  );
  const post = f.db.raw.prepare(
    "INSERT INTO credit_ledger(operation,owner,kind,ref,proof,amount,available,held,created) SELECT ?,owner,'topup',?,?,?,1000000,0,since FROM product_members",
  );
  for (const [id, proof, cents, offset] of [
    ['empty', '', 100, 0],
    ['zero', 'zero', 0, 0],
    ['early', 'early', 100, 1],
    ['valid', 'posted', 100, 0],
  ] as const) {
    order.run(id, cents, offset);
    post.run('topup/' + id, id, proof, cents * 10000);
  }
  await f.cron();
  assert.equal(f.facts().filter((row) => row.name === EVENT.CREDIT).length, 1);
  const rows = f.db.raw
    .prepare('SELECT source FROM product_deliveries WHERE name=?')
    .all(EVENT.CREDIT);
  assert.deepEqual(
    rows.map((row) => row.source),
    ['valid'],
  );
});
