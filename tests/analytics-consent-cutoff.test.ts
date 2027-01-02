import assert from 'node:assert/strict';
import test from 'node:test';

import { EVENT } from '@gyblos/sdk-analytics';

import { latch } from './support/desktop-stream';
import { asMap } from './support/gateway';
import { journey as fixture } from './support/gateway-journey';

const consent = '/api/console/analytics/consent';
const day = 86400000;

void test('a delayed login cannot recreate membership after withdrawal or attach the old choice to a later opt-in', async (t) => {
  const f = await fixture(t);
  f.enable();
  const first = await f.signin(await f.visit());
  const old = await f.visit();
  const started = latch();
  const release = latch();
  const batch = f.db.batch.bind(f.db);
  f.db.batch = async (statements) => {
    if (
      statements.some(
        (s) =>
          'sql' in s &&
          typeof s.sql === 'string' &&
          s.sql.includes('INSERT OR IGNORE INTO product_members'),
      )
    ) {
      started.resolve();
      await release.promise;
    }
    return batch(statements);
  };
  const pending = f.signin(old);
  const totals = () =>
    Object.values(
      f.db.raw
        .prepare(
          'SELECT (SELECT count(*) FROM product_members) members, (SELECT count(*) FROM product_deliveries) deliveries',
        )
        .get() ?? {},
    );
  try {
    await Promise.race([
      started.promise,
      pending.then(() => assert.fail('login was not paused')),
    ]);
    assert.equal(
      (
        await f.request(
          consent,
          { enabled: false },
          first,
          '',
          f.env.ORIGIN,
          '7',
        )
      ).status,
      200,
    );
    await f.cron();
    assert.deepEqual(totals(), [0, 0]);
    assert.equal(
      f.db.raw.prepare('SELECT count(*) n FROM product_removals').get()?.n,
      0,
    );
  } finally {
    release.resolve();
    await pending;
    f.db.batch = batch;
  }
  assert.deepEqual(totals(), [0, 0]);
  await f.signin(old);
  assert.deepEqual(totals(), [0, 0]);
  await f.signin(await f.visit());
  assert.deepEqual(totals(), [1, 2]);
  await f.signin(old);
  assert.equal(
    f.db.raw
      .prepare('SELECT count(*) n FROM product_visits WHERE person IS NOT NULL')
      .get()?.n,
    1,
  );
  await f.cron();
  assert.equal(f.facts().filter((fact) => fact.name === EVENT.VISIT).length, 1);
});

void test('the gateway discards the withdrawal cutoff together with expired anonymous choices during a pause', async (t) => {
  const f = await fixture(t);
  f.enable();
  const session = await f.signin(await f.visit());
  await f.visit();
  const db = f.db.raw;
  const count = () =>
    Object.values(
      db
        .prepare(
          'SELECT (SELECT count(*) FROM product_withdrawals) barriers,(SELECT count(*) FROM product_visits) visits',
        )
        .get() ?? {},
    );
  const revoke = () =>
    f.request(consent, { enabled: false }, session, '', f.env.ORIGIN, '7');
  assert.equal((await revoke()).status, 200);
  assert.equal((await revoke()).status, 200);
  assert.deepEqual(count(), [1, 1]);
  Object.assign(f.env, { PRODUCT_ANALYTICS: '0' });
  for (const age of [29, 30]) {
    const at = Date.now() - age * day;
    db.prepare('UPDATE product_visits SET started=?').run(at);
    db.prepare('UPDATE product_withdrawals SET requested=?').run(at);
    await f.cron();
    assert.deepEqual(count(), age === 29 ? [1, 1] : [0, 0]);
  }
});

for (const [phase, choice] of [
  ['validation', 'browser'],
  ['write', 'browser'],
  ['validation', 'account'],
  ['write', 'account'],
] as const) {
  void test(
    'withdrawing while a ' +
      choice +
      ' opt-in waits for ' +
      phase +
      ' does not enroll the account again',
    async (t) => {
      const f = await fixture(t);
      f.enable();
      const first = await f.signin(await f.visit());
      const second = await f.session();
      const { revision } = await asMap(
        await f.request(consent, undefined, second),
      );
      assert.equal(typeof revision, 'string');
      const intent =
        choice === 'browser'
          ? { enabled: true, revision }
          : { enabled: true, account: true };
      const started = latch();
      const release = latch();
      const batch = f.db.batch.bind(f.db);
      if (phase === 'validation') {
        Object.assign(f.env, {
          ANALYTICS_LIMITER: {
            async limit() {
              f.enable();
              started.resolve();
              await release.promise;
              return { success: true };
            },
          },
        });
      } else {
        f.db.batch = async (statements) => {
          if (
            statements.some(
              (s) =>
                'sql' in s &&
                typeof s.sql === 'string' &&
                s.sql.includes('INSERT INTO product_visits'),
            )
          ) {
            started.resolve();
            await release.promise;
          }
          return batch(statements);
        };
      }
      const pending = f.request(consent, intent, second);
      try {
        await Promise.race([
          started.promise,
          pending.then(() => assert.fail('enrollment was not paused')),
        ]);
        const off = await f.request(
          consent,
          { enabled: false },
          first,
          '',
          f.env.ORIGIN,
          '7',
        );
        assert.equal(off.status, 200);
      } finally {
        release.resolve();
        f.db.batch = batch;
      }
      const response = await pending;
      for (const table of [
        'product_members',
        'product_visits',
        'product_deliveries',
      ])
        assert.equal(
          f.db.raw.prepare('SELECT count(*) n FROM ' + table).get()?.n,
          0,
        );
      assert.equal(response.status, 409);
      assert.equal(response.headers.get('set-cookie'), null);
    },
  );
}

void test('a simultaneous account opt-in cannot override withdrawal but a later choice can', async (t) => {
  const f = await fixture(t);
  f.enable();
  const session = await f.session();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const update = (enabled: boolean) =>
    f.request(
      consent,
      enabled ? { enabled, account: true } : { enabled },
      session,
    );
  assert.equal((await update(true)).status, 200);
  assert.equal((await update(false)).status, 200);
  assert.equal((await update(true)).status, 409);
  now++;
  const next = await update(true);
  assert.equal(next.status, 200);
  assert.equal((await asMap(next)).enabled, true);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM product_members').get()?.n,
    1,
  );
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM product_visits').get()?.n,
    1,
  );
});
