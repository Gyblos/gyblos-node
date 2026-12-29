import assert from 'node:assert/strict';
import test from 'node:test';

import { day } from './support/analytics-market';
import { latch } from './support/desktop-stream';
import { order, topupPath, withCard } from './support/gateway-credits';
import { journey } from './support/gateway-journey';
import {
  managedGateway,
  paidInput,
  paidReply,
} from './support/gateway-managed';

const consent = '/api/console/analytics/consent';
void test('pre-admission failures collect known unmet demand, group all other names and never leak the submitted model', async (t) => {
  const jobs: Promise<unknown>[] = [];
  const f = await managedGateway(t, undefined, {
    now: Date.now,
    waitUntil: (task) => jobs.push(task),
  });
  const source = await journey(t);
  source.enable(f.env);
  Object.assign(f.env, {
    INFERENCE_METRICS: '1',
    ANALYTICS_MODELS: '["managed/absent"]',
  });
  const key = await f.spend();
  const send = (model: string) => f.post(key, { ...paidInput, model });
  assert.equal((await send('managed/absent')).status, 404);
  await Promise.all(jobs);
  const rows = () =>
    f.db.raw
      .prepare('SELECT model,total FROM product_refusals ORDER BY model')
      .all();
  assert.equal(rows().length, 0);
  assert.equal(
    (await f.request(consent, { enabled: true }, f.cookie)).status,
    200,
  );
  for (const name of [
    'managed/absent',
    'managed/absent',
    'managed/secret-canary',
  ])
    assert.equal((await send(name)).status, 404);
  await Promise.all(jobs);
  assert.deepEqual(
    rows().map((row) => ({ ...row })),
    [
      { model: 'managed/absent', total: 2 },
      { model: 'other', total: 1 },
    ],
  );
  f.db.raw.exec('UPDATE key_policy SET external=1');
  assert.equal((await send('openai/not-connected')).status, 404);
  await Promise.all(jobs);
  assert.equal(rows().find((item) => item.model === 'other')?.total, 1);
  assert.equal(rows().find((item) => item.model === '')?.total, 1);
  f.db.raw.exec('DROP TABLE product_refusals');
  assert.equal((await send('managed/absent')).status, 404);
  await Promise.all(jobs);
});
void test('only confirmed failures can enter card alerts, expiry remains distinct, replay is harmless and financial state is unchanged', async (t) => {
  const jobs: Promise<unknown>[] = [];
  const f = await withCard(t, { waitUntil: (task) => jobs.push(task) });
  const source = await journey(t);
  source.enable(f.env);
  await f.request(consent, { enabled: true }, f.cookie);
  assert.equal((await f.request(topupPath, order(), f.cookie)).status, 200);
  const failure = 'checkout.session.async_payment_failed';
  const failed = () =>
    f.db.raw.prepare('SELECT reason FROM product_checkout').all();
  assert.equal(failed().length, 0);
  await f.webhook(failure, { ...f.checkout, id: 'cs_mismatch' });
  await f.webhook(failure, f.checkout, false);
  await Promise.all(jobs);
  assert.equal(failed().length, 0);
  const event = { ...f.checkout, status: 'complete' };
  await f.webhook(failure, event);
  await f.webhook(failure, event);
  await Promise.all(jobs);
  assert.deepEqual(
    failed().map((row) => row.reason),
    ['failed'],
  );
  assert.equal((await f.balance()).availableMicros, 0);
  f.markPaid();
  assert.equal((await f.webhook()).status, 200);
  assert.equal((await f.balance()).availableMicros, 5000000);
  assert.equal(
    (await f.request(consent, { enabled: false }, f.cookie)).status,
    200,
  );
  assert.equal(failed().length, 0);
});
void test('a missing attribution store never changes admission, charging or delivery', async (t) => {
  const jobs: Promise<unknown>[] = [];
  const f = await managedGateway(t, undefined, {
    now: Date.now,
    waitUntil: (task) => jobs.push(task),
  });
  const source = await journey(t);
  source.enable(f.env);
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  await f.request(consent, { enabled: true }, f.cookie);
  await f.fund();
  const key = await f.spend();
  assert.equal((await f.post(key)).status, 200);
  await Promise.all(jobs);
  const choices = () =>
    f.db.raw
      .prepare('SELECT alternate FROM product_choices ORDER BY rowid')
      .all();
  assert.deepEqual(
    choices().map((row) => row.alternate),
    [0],
  );
  assert.equal(f.calls.length, 1);
  f.db.raw.exec('DROP TABLE product_choices');
  assert.equal((await f.post(key)).status, 200);
  await Promise.all(jobs);
  assert.equal(f.calls.length, 2);
});
void test('an observed BYOK-first transition survives gateway history expiry with a fixed conversion horizon and deletion', async (t) => {
  const f = await journey(t);
  f.enable();
  const session = await f.signin(await f.visit());
  const now = Date.now();
  const first = now - 20 * day;
  f.db.raw.prepare('UPDATE product_members SET since=?').run(first - day);
  const add = f.db.raw.prepare(
    "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT ?,owner,'app',?,'hidden','ok',?,5 FROM product_members",
  );
  add.run('one', 'openrouter', first);
  add.run('two', 'gyblos', first + day);
  await f.cron();
  await f.cron();
  f.db.raw.exec('DELETE FROM requests');
  await f.cron();
  const read = () =>
    f.db.raw.prepare('SELECT byok,network,managed FROM product_paths').get();
  assert.deepEqual(
    { ...read() },
    { byok: first + 5, network: first + day + 5, managed: null },
  );
  await f.request(consent, { enabled: false }, session, '', f.env.ORIGIN, '7');
  assert.equal(read(), undefined);
});

void test('a busy first seller sends exactly one call to the alternate with a separately matched capture', async (t) => {
  const jobs: Promise<unknown>[] = [];
  const started = latch();
  const release = latch();
  let sent = 0;
  const f = await managedGateway(
    t,
    async () => {
      if (++sent === 1) {
        started.resolve();
        await release.promise;
      }
      return Response.json(paidReply());
    },
    { now: Date.now, waitUntil: (task) => jobs.push(task) },
  );
  const source = await journey(t);
  source.enable(f.env);
  Object.assign(f.env, { INFERENCE_METRICS: '1' });
  f.configure([f.seller, { ...f.other, models: f.seller.models }]);
  await f.request(consent, { enabled: true }, f.cookie);
  await f.fund();
  const key = await f.spend();
  const send = () =>
    f.post(key, paidInput, { 'x-gyblos-session': 'same-synthetic-session' });
  const first = Promise.resolve(send());
  try {
    await Promise.race([
      started.promise,
      first.then(() => assert.fail('first call must hold a slot')),
    ]);
    assert.equal((await send()).status, 200);
  } finally {
    release.resolve();
    await first;
  }
  await Promise.all(jobs);
  assert.equal(sent, 2);
  const results = f.db.raw
    .prepare(
      "SELECT c.alternate FROM product_choices c JOIN credit_ledger l ON c.id=l.ref AND c.owner=l.owner WHERE l.kind='capture' ORDER BY alternate",
    )
    .all();
  assert.deepEqual(
    results.map((row) => row.alternate),
    [0, 1],
  );
});
