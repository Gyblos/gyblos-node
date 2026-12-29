import assert from 'node:assert/strict';
import { test } from 'node:test';

import { asMap } from './support/gateway';
import { journey } from './support/gateway-journey';

const connections = '/api/console/connections';
const trial = '/api/console/trial';
const provider = 'openrouter';
const input = {
  provider,
  model: 'vendor/model',
  secret: 'sensitive-connection-canary',
};
const consent = '/api/console/analytics/consent';

void test('BYOK counts saves and removals independently from failures, excludes other visitors and erases on withdrawal', async (t) => {
  const f = await journey(t);
  f.enable();
  const session = await f.signin(await f.visit());
  const save = (body: unknown, cookie = session, workspace = '7') =>
    f.request(connections, body, cookie, '', f.env.ORIGIN, workspace);
  const remove = () =>
    f.request(
      connections + '/delete',
      { provider },
      session,
      '',
      f.env.ORIGIN,
      '7',
    );
  assert.equal((await save({ provider })).status, 400);
  assert.equal((await save(input)).status, 200);
  assert.equal((await save(input)).status, 200);
  assert.equal((await remove()).status, 200);
  assert.equal((await remove()).status, 404);
  assert.equal((await save(input, await f.session('guest'), '8')).status, 200);
  await f.flush();
  const rows = () =>
    f.db.raw.prepare('SELECT * FROM product_activities ORDER BY kind').all();
  assert.deepEqual(
    rows().map((row) => [row.kind, row.total]),
    [
      ['byok_remove_failed', 1],
      ['byok_removed', 1],
      ['byok_save_failed', 1],
      ['byok_saved', 2],
    ],
  );
  assert.doesNotMatch(JSON.stringify(rows()), /vendor|openrouter|canary/);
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
  assert.deepEqual(rows(), []);
  assert.equal((await save(input)).status, 200);
  await f.flush();
  assert.deepEqual(rows(), []);
});

void test('welcome confirmations distinguish returned grants, age, capacity and technical refusals, never preview reads or private fields', async (t) => {
  let state = 'young';
  let existing: boolean | undefined;
  const f = await journey(t, {
    bridge: async (a, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      if (command === 'poll') return Response.json({ accountId: a.id });
      if (state === 'offline') throw Error('private-error-canary');
      if (state === 'login') return Response.json({}, { status: 401 });
      return Response.json({ state, existing, raw: 'secret-canary' });
    },
  });
  f.enable();
  const session = await f.signin(await f.visit());
  const request = (body?: unknown) =>
    f.request(trial, body, session, '', f.env.ORIGIN, '7');
  assert.equal((await request()).status, 200);
  assert.equal((await request({})).status, 400);
  for (const value of [
    'young',
    'full',
    'expired',
    'other',
    'disabled',
    'unavailable',
    'unknown-canary',
    'login',
    'offline',
    'granted',
  ]) {
    state = value;
    await request({ confirm: true });
  }
  existing = true;
  const response = await asMap(await request({ confirm: true }));
  assert.deepEqual(response, { state: 'granted' });
  existing = false;
  await request({ confirm: true });
  await f.flush();
  const rows = f.db.raw
    .prepare('SELECT kind,total FROM product_activities ORDER BY kind')
    .all();
  assert.deepEqual(
    rows.map((row) => [row.kind, row.total]),
    [
      ['claim_disabled', 1],
      ['claim_existing', 1],
      ['claim_expired', 1],
      ['claim_full', 1],
      ['claim_granted', 1],
      ['claim_login', 1],
      ['claim_other', 1],
      ['claim_returned', 1],
      ['claim_unavailable', 3],
      ['claim_young', 1],
    ],
  );
});

void test('pending device polling is not an exit, explicit cancellation is, and a later completion wins', async (t) => {
  let pending = true;
  const f = await journey(t, {
    bridge: async (a, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      return pending
        ? Response.json({}, { status: 202 })
        : Response.json({ accountId: a.id });
    },
  });
  f.enable();
  const visit = await f.visit();
  const start = await f.request(
    '/api/console/device',
    { login: 'pilot' },
    visit,
  );
  const proof = start.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
  const poll = (cancel: boolean) =>
    f.request('/api/auth/device', { cancel }, visit + '; ' + proof);
  const exits = async () => {
    await f.flush();
    return f.db.raw
      .prepare(
        'SELECT reason FROM product_exits e JOIN product_logins l ON l.id=e.id WHERE l.completed IS NULL',
      )
      .all()
      .map((row) => row.reason);
  };
  assert.equal((await poll(false)).status, 202);
  assert.deepEqual(await exits(), []);
  assert.equal((await poll(true)).status, 200);
  assert.deepEqual(await exits(), ['cancelled']);
  pending = false;
  assert.equal((await poll(false)).status, 200);
  assert.deepEqual(await exits(), []);
});

void test('a failed optional activity sink does not break provider management', async (t) => {
  const f = await journey(t);
  f.enable();
  const session = await f.signin(await f.visit());
  f.db.raw.exec('DROP TABLE product_activities');
  assert.equal(
    (await f.request(connections, input, session, '', f.env.ORIGIN, '7'))
      .status,
    200,
  );
  await f.flush();
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM connections').get()?.n,
    1,
  );
});
