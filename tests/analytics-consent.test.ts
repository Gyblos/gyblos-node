import assert from 'node:assert/strict';
import test from 'node:test';

import { EVENT } from '@gyblos/sdk-analytics';

import { journey as fixture } from './support/gateway-journey';

const consent = '/api/console/analytics/consent';
const day = 86400000;

void test('a stale tab can withdraw linked consent only with the matching active session', async (t) => {
  const f = await fixture(t);
  f.enable();
  const visitor = await f.visit();
  const session = await f.signin(visitor);
  const withdraw = (cookie: string) =>
    f.request(consent, { enabled: false }, cookie, '', f.env.ORIGIN, '');
  const counts = () =>
    Object.values(
      f.db.raw
        .prepare(
          'SELECT (SELECT count(*) FROM product_members) members,(SELECT count(*) FROM product_deliveries) deliveries,(SELECT count(*) FROM product_removals) removals',
        )
        .get() ?? {},
    );
  assert.deepEqual(counts(), [1, 2, 0]);
  assert.equal((await withdraw(visitor)).status, 401);
  assert.equal(
    (await withdraw(visitor + '; ' + (await f.session('guest')))).status,
    401,
  );
  assert.deepEqual(counts(), [1, 2, 0]);
  assert.equal((await withdraw(session)).status, 200);
  assert.deepEqual(counts(), [0, 0, 2]);
  await f.cron();
  assert.deepEqual(f.facts(), []);
});
void test('an old linked visit cannot collect new device login attempts or exits from a shared browser', async (t) => {
  const f = await fixture(t);
  f.enable();
  const visitor = await f.visit();
  const proof = async () => {
    const response = await f.request(
      '/api/console/device',
      { login: 'pilot' },
      visitor,
    );
    assert.equal(response.status, 200);
    await f.flush();
    return response.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');
  };
  const pending = await proof();
  await f.signin(visitor);
  const later = await proof();
  for (const flow of [pending, later]) {
    assert.equal(
      (
        await f.request(
          '/api/auth/device',
          { cancel: true },
          visitor + '; ' + flow,
        )
      ).status,
      200,
    );
    await f.flush();
  }
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM product_exits').get()?.n,
    0,
  );
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM product_logins').get()?.n,
    2,
  );
});
for (const mode of ['paused', 'gpc']) {
  void test(
    'successful sign-out clears analytics cookies even with ' + mode,
    async (t) => {
      const f = await fixture(t);
      f.enable();
      const session = await f.signin(await f.visit());
      if (mode === 'paused') Object.assign(f.env, { PRODUCT_ANALYTICS: '0' });
      const names = [
        '__Host-gyblos-stats',
        '__Host-gyblos-web-journey',
        '__Host-gyblos-device-journey',
      ];
      const response = await f.app.request(
        f.env.ORIGIN + '/api/auth/sign-out',
        {
          method: 'POST',
          body: '{}',
          headers: {
            origin: f.env.ORIGIN,
            'content-type': 'application/json',
            'x-gyblos-console': '1',
            'x-gyblos-workspace': '7',
            'sec-gpc': mode === 'gpc' ? '1' : '0',
            cookie: [
              session,
              ...names.slice(1).map((name) => name + '=' + crypto.randomUUID()),
            ].join('; '),
          },
        },
        f.env,
      );
      assert.equal(response.status, 200);
      for (const name of names)
        assert.ok(
          response.headers
            .getSetCookie()
            .some(
              (line) =>
                line.startsWith(name + '=;') && line.includes('Max-Age=0'),
            ),
          name,
        );
      assert.equal(
        f.db.raw.prepare('SELECT count(*) n FROM product_members').get()?.n,
        1,
      );
    },
  );
}

void test('a returning consented account links a new anonymous visit at sign-in even when it started the previous day', async (t) => {
  const f = await fixture(t);
  f.enable();
  await f.signin(await f.visit());
  f.db.raw
    .prepare('UPDATE product_members SET since=?')
    .run(Date.now() - 2 * day);
  const visitor = await f.visit();
  f.db.raw
    .prepare('UPDATE product_visits SET started=? WHERE person IS NULL')
    .run(Date.now() - day);
  const before = Date.now();
  const visit = f.db.raw
    .prepare('SELECT visit FROM product_visits WHERE person IS NULL')
    .get()?.visit;
  await f.signin(visitor);
  await f.cron();
  const link = f.facts().find((fact) => fact.operation === visit);
  assert.equal(link?.name, EVENT.VISIT);
  assert.ok(Number(link?.occurred) >= before);
});
