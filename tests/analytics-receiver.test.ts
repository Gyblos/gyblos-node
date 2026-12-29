import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  closed,
  expire,
  receiveBrowser,
  receiveFact,
} from '@gyblos/analytics/app';
import {
  createBrowser,
  createServer,
  EVENT,
  VERSION,
} from '@gyblos/sdk-analytics';

import { createSqliteCreditsD1 } from './support/free-credits-d1';

const now = 1800000000000;
const day = 86400000;
const origin = 'https://console.example';
const id = (value: number) =>
  '00000000-0000-4000-8000-' + String(value).padStart(12, '0');
const intent = {
  id: id(1),
  name: EVENT.LOGIN,
  properties: { provider: 'github' },
  version: VERSION,
  time: now,
};
const batch = JSON.stringify([intent]);
const fact = {
  owner: id(1),
  operation: id(2),
  time: now,
  name: EVENT.SESSION,
  version: VERSION,
};
const body = JSON.stringify(fact);
function fixture(t: TestContext) {
  const db = createSqliteCreditsD1(
    new URL('../apps/analytics/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const env = {
    ANALYTICS_DB: db,
    ANALYTICS_ENABLED: '1',
    ANALYTICS_ORIGIN: origin,
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
  };
  const click = (data = batch) => receiveBrowser(env, data, origin, true, now);
  const record = (data = body) => receiveFact(env, data, now);
  const rows = () => db.raw.prepare('SELECT * FROM analytics_intents').all();
  const facts = () => db.raw.prepare('SELECT * FROM analytics_facts').all();
  return { db, env, click, record, rows, facts };
}
void test('collection defaults closed, requires trusted consent and an exact secure origin', async (t) => {
  const { env, rows, facts } = fixture(t);
  assert.equal(closed().status, 404);
  for (const value of ['', '0', 'true']) {
    const disabled = { ...env, ANALYTICS_ENABLED: value };
    assert.equal(
      await receiveBrowser(disabled, batch, origin, true, now),
      false,
    );
    assert.equal(await receiveFact(disabled, body, now), false);
  }
  for (const source of [
    '',
    origin + '.example',
    origin + '/',
    'null',
    'http://console.example',
  ])
    assert.equal(await receiveBrowser(env, batch, source, true, now), false);
  assert.equal(
    await receiveBrowser(
      { ...env, ANALYTICS_ORIGIN: 'http://console.example' },
      batch,
      'http://console.example',
      true,
      now,
    ),
    false,
  );
  assert.equal(await receiveBrowser(env, batch, origin, false, now), false);
  for (const limit of [
    async () => ({ success: false }),
    async () => {
      throw Error('canary');
    },
  ]) {
    const blocked = { ...env, ANALYTICS_LIMITER: { limit } };
    assert.equal(
      await receiveBrowser(blocked, batch, origin, true, now),
      false,
    );
    assert.equal(await receiveFact(blocked, body, now), false);
  }
  assert.deepEqual([rows().length, facts().length], [0, 0]);
});
void test('SDK to D1 accepts only projected values and keeps anonymous clicks separate', async (t) => {
  const { rows, facts, click, record } = fixture(t);
  let n = 0;
  const browser = createBrowser({
    now: () => now,
    id: () => id(++n),
    consent: () => true,
    send: click,
  });
  browser.track(EVENT.LOGIN, { provider: 'github' });
  browser.track(EVENT.COPY, { language: 'python' });
  browser.track(EVENT.TOPUP, { surface: 'balance' });
  await browser.flush();
  const server = createServer({
    owner: id(1),
    now: () => now,
    sink: (event) => record(JSON.stringify(event)),
  });
  assert.equal(await server.record(EVENT.SESSION, id(2)), true);
  assert.deepEqual(
    rows()
      .map((row) => row.dimension)
      .sort(),
    ['balance', 'github', 'python'],
  );
  assert.ok(rows().every((row) => !('owner' in row) && row.received === now));
  assert.equal(facts()[0]?.owner, id(1));
});
void test('invalid mixed batches and forged, stale or oversized facts never persist', async (t) => {
  const { click, record, rows, facts } = fixture(t);
  for (const invalid of [
    '',
    '{',
    ' '.repeat(16385),
    body,
    JSON.stringify([fact]),
    JSON.stringify([intent, { ...intent, id: id(2), owner: id(5) }]),
    JSON.stringify([intent, intent]),
    JSON.stringify([{ ...intent, time: now - 300001 }]),
    JSON.stringify(
      Array.from({ length: 21 }, (_, index) => ({ ...intent, id: id(index) })),
    ),
  ])
    assert.equal(await click(invalid), false);
  for (const invalid of [
    '{',
    batch,
    ' '.repeat(4096) + body,
    ...[
      { owner: 'canary' },
      { headers: 'canary' },
      { version: 2 },
      { time: now + 300001 },
      { time: now - 30 * day },
      { name: EVENT.LOGIN },
    ].map((change) => JSON.stringify({ ...fact, ...change })),
  ])
    assert.equal(await record(invalid), false);
  assert.deepEqual([rows().length, facts().length], [0, 0]);
});
void test('parallel retries insert once and conflicting identity rolls back the whole batch', async (t) => {
  const { click, record, rows, facts } = fixture(t);
  assert.ok(
    (await Promise.all(Array.from({ length: 10 }, () => click()))).every(
      Boolean,
    ),
  );
  assert.ok(
    (await Promise.all(Array.from({ length: 10 }, () => record()))).every(
      Boolean,
    ),
  );
  assert.equal(
    await click(
      JSON.stringify([
        { ...intent, id: id(9) },
        { ...intent, time: now - 1 },
      ]),
    ),
    false,
  );
  assert.equal(await record(JSON.stringify({ ...fact, owner: id(9) })), false);
  assert.deepEqual([rows().length, facts().length], [1, 1]);
  assert.equal(facts()[0]?.owner, id(1));
});
void test('failed batch rolls back, lost acknowledgement can be retried, expiry runs while paused', async (t) => {
  const { env, db, click, record, rows, facts } = fixture(t);
  db.failNext({ kind: 'statement', marker: 'analytics_intents' });
  assert.equal(await click(), false);
  assert.equal(rows().length, 0);
  db.failNext({ kind: 'batch', marker: 'analytics_facts' });
  assert.equal(await record(), false);
  assert.equal(await record(), true);
  assert.equal(await click(), true);
  await expire(env, now + 30 * day - 1);
  assert.deepEqual([rows().length, facts().length], [1, 1]);
  await expire({ ...env, ANALYTICS_ENABLED: '0' }, now + 30 * day);
  assert.deepEqual([rows().length, facts().length], [0, 0]);
});

void test('expiry drains several pages without retaining retried records or deleting fresh records', async (t) => {
  const { env, click, rows, record, facts } = fixture(t);
  for (let page = 0; page < 101; page++) {
    const group = Array.from({ length: 20 }, (_, offset) => ({
      ...intent,
      id: id(page * 20 + offset + 1),
    }));
    assert.equal(await click(JSON.stringify(group)), true);
  }
  assert.equal(await record(), true);
  assert.equal(
    await receiveBrowser(env, batch, origin, true, now + 1000),
    true,
  );
  assert.equal(await receiveFact(env, body, now + 1000), true);
  assert.equal(
    await receiveBrowser(
      env,
      JSON.stringify([{ ...intent, id: id(5000), time: now + 1 }]),
      origin,
      true,
      now + 1,
    ),
    true,
  );
  await expire(env, now + 30 * day);
  assert.equal(rows().length, 1);
  assert.equal(rows()[0]?.id, id(5000));
  assert.equal(facts().length, 0);
});
void test('operation IDs are scoped to fact type and signup is unique within the retained window', async (t) => {
  const { record, facts } = fixture(t);
  for (const name of [EVENT.SIGNUP, EVENT.KEY, EVENT.REVOKED]) {
    const data = JSON.stringify({ ...fact, name });
    assert.equal(await record(data), true);
    assert.equal(await record(data), true);
  }
  assert.equal(
    await record(
      JSON.stringify({ ...fact, name: EVENT.SIGNUP, operation: id(5) }),
    ),
    false,
  );
  assert.equal(facts().length, 3);
});

void test('visits and batched committed transitions are replay-safe, deletable and protected from late reintroduction', async (t) => {
  const { forget, receiveFacts, refresh } =
    await import('@gyblos/analytics/app');
  const { db, env, rows, facts } = fixture(t);
  const click = (visit: string) =>
    receiveBrowser(env, batch, origin, true, now, visit);
  assert.ok(await click(id(10)));
  assert.equal(rows()[0]?.visit, id(10));
  assert.equal(await click(id(11)), false);
  const registration = { ...fact, name: EVENT.SIGNUP };
  const purchase = { ...fact, name: EVENT.CREDIT, operation: id(3) };
  const submit = (items: unknown[]) =>
    receiveFacts(env, JSON.stringify(items), now);
  assert.equal(
    await submit([registration, { ...purchase, owner: 'canary' }]),
    false,
  );
  assert.equal(facts().length, 0);
  assert.ok(await submit([registration, purchase]));
  assert.ok(await submit([registration, purchase]));
  assert.equal(facts().length, 2);
  await refresh(env, now + day * 31);
  assert.equal(
    db.raw.prepare('SELECT paid FROM analytics_cohorts').get()?.paid,
    1,
  );
  const disabled = { ...env, ANALYTICS_ENABLED: '0' };
  assert.equal(await forget(disabled, 'invalid', now), false);
  assert.ok(await forget(disabled, fact.owner, now));
  assert.ok(await forget(disabled, id(10), now));
  assert.ok(await forget(disabled, id(10), now));
  assert.equal(rows().length, 0);
  assert.equal(await click(id(10)), false);
  assert.equal(await submit([registration, purchase]), false);
  assert.equal(await receiveFact(env, body, now), false);
  for (const table of [
    'analytics_accounts',
    'analytics_credits',
    'analytics_activity',
    'analytics_cohorts',
    'analytics_facts',
  ]) {
    assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM ' + table).get()?.n, 0);
  }
});

void test('large mixed server batches use fixed statement counts and preserve tenant and UTC boundaries', async (t) => {
  const { receiveFacts } = await import('@gyblos/analytics/app');
  const { db, env, facts } = fixture(t);
  const prepare = t.mock.method(db, 'prepare');
  const items = Array.from({ length: 64 }, (_, i) => ({
    ...fact,
    owner: id(1 + Math.floor(i / 4)),
    operation: id(100 + i),
    name: [EVENT.CREDIT, EVENT.SIGNUP, EVENT.EXTERNAL, EVENT.EXTERNAL][i % 4],
    time: now - (i % 4 === 1 ? 2 * day : i % 4 === 2 ? day : 0),
  }));
  const send = () => receiveFacts(env, JSON.stringify(items), now);
  assert.ok(await send());
  assert.ok(prepare.mock.calls.length <= 6, String(prepare.mock.calls.length));
  assert.ok(await send());
  assert.equal(facts().length, 64);
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_credits').get()?.n,
    16,
  );
  assert.equal(
    db.raw.prepare('SELECT count(*) n FROM analytics_activity').get()?.n,
    32,
  );
  const stream = items.map((item, i) => ({
    ...item,
    name: EVENT.EXTERNAL,
    operation: id(300 + i),
  }));
  const before = prepare.mock.calls.length;
  assert.ok(await receiveFacts(env, JSON.stringify(stream), now));
  assert.equal(prepare.mock.calls.length - before, 2);
  assert.equal(
    await receiveFacts(
      env,
      JSON.stringify([
        { ...fact, operation: id(500) },
        ...items.slice(0, 62),
        { ...items[63], owner: id(88) },
      ]),
      now,
    ),
    false,
  );
  assert.equal(facts().length, 128);
});
