import assert from 'node:assert/strict';
import test from 'node:test';

import { EVENT } from '@gyblos/sdk-analytics';

import { asMap } from './support/gateway';
import { arrivingCookies, journey as fixture } from './support/gateway-journey';

const consent = '/api/console/analytics/consent';
const day = 86400000;

void test('a stale tab can withdraw linked consent only with the matching active session', async (t) => {
  const f = await fixture(t);
  f.enable();
  const visitor = await f.visit();
  const { revision } = await asMap(
    await f.request(consent, undefined, visitor),
  );
  const session = await f.signin(visitor);
  const withdraw = (cookie: string) =>
    f.request(
      consent,
      { enabled: false, revision },
      cookie,
      '',
      f.env.ORIGIN,
      '',
    );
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
    const response = await f.start(visitor);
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

void test('anonymous withdrawal is tied to the choice on screen even when both session and cookie are replaced', async (t) => {
  const f = await fixture(t);
  f.enable();
  Object.assign(f.env, { ANALYTICS_ACCOUNTS: '["7","8"]' });
  const visitor = await f.visit();
  const displayed = await asMap(await f.request(consent, undefined, visitor));
  const session = await f.signin(visitor);
  const logout = await f.request(
    '/api/auth/sign-out',
    {},
    session,
    '',
    f.env.ORIGIN,
    '7',
  );
  assert.equal(logout.status, 200);
  const otherVisitor = await f.visit();
  const other = await asMap(await f.request(consent, undefined, otherVisitor));
  const replacement = await f.signin(otherVisitor, 'guest');
  const withdraw = (cookie: string, revision: unknown) =>
    f.request(
      consent,
      { enabled: false, revision },
      cookie,
      '',
      f.env.ORIGIN,
      '',
    );
  const count = () =>
    f.db.raw.prepare('SELECT count(*) n FROM product_members').get()?.n;
  assert.equal(count(), 2);
  for (const cookie of [replacement, '', await f.session('guest')]) {
    const stale = await withdraw(cookie, displayed.revision);
    assert.equal(stale.status, 409);
    assert.deepEqual((await asMap(stale)).error, {
      message: 'consent_changed',
      type: 'gateway_error',
      code: 'consent_changed',
    });
    assert.equal(stale.headers.get('set-cookie'), null);
    assert.equal(count(), 2);
  }
  assert.equal((await withdraw(replacement, undefined)).status, 409);
  assert.equal(count(), 2);
  assert.equal(typeof displayed.revision, 'string');
  assert.notEqual(displayed.revision, other.revision);
  const raw = f.db.raw.prepare('SELECT token,visit FROM product_visits').all();
  for (const { token, visit } of raw) {
    assert.notEqual(displayed.revision, token);
    assert.notEqual(displayed.revision, visit);
  }
  assert.equal((await withdraw(replacement, other.revision)).status, 200);
  assert.equal(count(), 1);
  assert.equal(
    f.db.raw
      .prepare('SELECT name FROM user JOIN product_members ON owner=id')
      .get()?.name,
    '7',
  );
});

void test('adding a browser from an old screen never restores an account or joins a replacement membership', async (t) => {
  const f = await fixture(t);
  f.enable();
  const first = await f.signin(await f.visit());
  const second = await f.session();
  const read = async () => asMap(await f.request(consent, undefined, second));
  const attach = (revision: unknown) =>
    f.request(consent, { enabled: true, revision }, second);
  const before = await read();
  assert.equal(before.account, true);
  assert.equal(before.enabled, false);
  const revoke = await f.request(
    consent,
    { enabled: false },
    first,
    '',
    f.env.ORIGIN,
    '7',
  );
  assert.equal(revoke.status, 200);
  const stale = await attach(before.revision);
  assert.equal((await read()).account, false);
  assert.equal(stale.status, 409);
  assert.equal(stale.headers.get('set-cookie'), null);
  assert.equal(
    (await f.request(consent, { enabled: true }, second)).status,
    409,
  );
  assert.equal((await read()).account, false);
  await f.signin(await f.visit());
  const current = await read();
  assert.equal(current.account, true);
  assert.equal(typeof current.revision, 'string');
  assert.notEqual(current.revision, before.revision);
  assert.equal((await attach(before.revision)).status, 409);
  assert.equal((await read()).enabled, false);
  const added = await attach(current.revision);
  assert.equal(added.status, 200);
  assert.match(added.headers.get('set-cookie') ?? '', /HttpOnly/i);
  assert.equal((await asMap(added)).enabled, true);
  const memberships = f.db.raw
    .prepare('SELECT person FROM product_members')
    .all();
  assert.equal(memberships.length, 1);
  assert.notEqual(current.revision, memberships[0]?.person);
  assert.equal(
    f.db.raw
      .prepare('SELECT count(*) n FROM product_visits WHERE person=?')
      .get(String(memberships[0]?.person))?.n,
    2,
  );
});

for (const mode of [
  'absent',
  'changed',
  'missing flow',
  'outdated tab',
  'wrong revision',
  'expired',
  'already completed',
]) {
  void test(
    'device sign-in still succeeds without collecting analytics when the original choice is ' +
      mode,
    async (t) => {
      const f = await fixture(t);
      f.enable();
      const initial = mode === 'absent' ? '' : await f.visit();

      const start =
        mode === 'outdated tab'
          ? await f.request('/api/console/device', { login: 'pilot' }, initial)
          : await f.start(
              initial,
              'pilot',
              mode === 'wrong revision' ? 'replaced' : undefined,
            );
      assert.equal(start.status, 200);
      await f.flush();
      if (mode === 'expired')
        f.db.raw.exec('UPDATE product_logins SET started=1');
      if (mode === 'already completed')
        f.db.raw.exec('UPDATE product_logins SET completed=started');
      const proof = start.headers
        .getSetCookie()
        .map((line) => line.split(';')[0])
        .filter(
          (line) =>
            mode !== 'missing flow' || !line?.includes('gyblos-device-journey'),
        )
        .join('; ');
      const current =
        mode === 'changed' || mode === 'absent' ? await f.visit() : initial;
      const result = await f.request(
        '/api/auth/device',
        {},
        current + '; ' + proof,
      );
      assert.equal(result.status, 200);
      assert.match(result.headers.get('set-cookie') ?? '', /session_token/);
      await f.flush();
      const row = f.db.raw
        .prepare(
          'SELECT (SELECT count(*) FROM product_members) members, (SELECT count(*) FROM product_visits WHERE person IS NOT NULL) linked, (SELECT count(*) FROM product_deliveries) deliveries, (SELECT count(*) FROM product_logins WHERE completed IS NOT NULL) completed',
        )
        .get();
      assert.deepEqual(
        { ...row },
        {
          members: 0,
          linked: 0,
          deliveries: 0,
          completed: Number(mode === 'already completed'),
        },
      );
      await f.cron();
      assert.deepEqual(f.facts(), []);
    },
  );
}

for (const previousBuild of [false, true]) {
  void test(
    'overlapping device sign-ins cannot enroll a delayed choice, previous build ' +
      previousBuild,
    async (t) => {
      const f = await fixture(t);
      f.enable();
      const earlier = await f.start('');
      const key = await f.visit();
      const current = await f.start(key, 'guest');
      await f.flush();
      const proof = arrivingCookies(current, earlier, previousBuild);
      const reply = await f.request('/api/auth/device', {}, key + '; ' + proof);
      assert.equal(reply.status, 200);
      await f.flush();
      const counts = f.db.raw
        .prepare(
          'SELECT (SELECT count(*) FROM product_members) members,(SELECT count(*) FROM product_deliveries) deliveries,count(*) attempts,count(completed) completed FROM product_logins',
        )
        .get();
      assert.deepEqual(
        { ...counts },
        { members: 0, deliveries: 0, attempts: 1, completed: 0 },
      );
    },
  );
}
