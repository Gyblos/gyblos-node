import assert from 'node:assert/strict';
import test from 'node:test';

import { asMap, sampleChat, setupConsole } from './support/gateway';

void test('public API health checks only the Worker and the model catalog still requires a key', async (t) => {
  const { app, db, env, calls } = await setupConsole();
  t.after(() => db.raw.close());
  const api = (path: string) => app.request(env.API_ORIGIN + path, {}, env);
  const health = await api('/v1/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal(health.headers.has('set-cookie'), false);
  assert.equal((await api('/v1/models')).status, 401);
  assert.equal((await api('/health')).status, 404);
  assert.equal(
    (await app.request(env.ORIGIN + '/health', {}, env)).status,
    200,
  );
  assert.deepEqual(calls, []);
});
void test('device proof, explicit signup list, origin and session required, no public Better Auth management surface', async (t) => {
  const { db, request } = await setupConsole({
    bridge: async (_user, task) =>
      Response.json(
        task === 'start'
          ? { userCode: 'ABCD-1234', expiresIn: 800 }
          : { accountId: '9' },
      ),
  });
  t.after(() => db.raw.close());
  assert.equal((await request('/api/console/summary')).status, 401);
  assert.equal(
    (
      await request(
        '/api/console/device',
        { login: 'guest' },
        '',
        '',
        'https://bad.example',
      )
    ).status,
    403,
  );
  assert.equal(
    (await request('/api/console/device', { login: 'other' })).status,
    403,
  );
  assert.equal(
    (await request('/api/auth/api-key/create', { name: 'injected' })).status,
    404,
  );
  const start = await request('/api/console/device', { login: 'pilot' });
  const response = await request(
    '/api/auth/device',
    {},
    start.headers.get('set-cookie')?.split(';')[0],
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.has('set-cookie'), false);
});
void test('a temporary buyer interruption preserves the same pending GitHub approval until it is resolved', async (t) => {
  const states = [202, 503, 202, 200];
  const steps = new Set<unknown>();
  const { db, request } = await setupConsole({
    bridge: async (a, command, body) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 600 });
      if (command !== 'poll') return Response.json({}, { status: 404 });
      steps.add(JSON.stringify(body));
      return Response.json({ accountId: a.id }, { status: states.shift() });
    },
  });
  t.after(() => db.raw.close());
  const challenge = (
    await request('/api/console/device', { login: 'pilot' })
  ).headers
    .get('set-cookie')
    ?.split(';')[0];
  assert.ok(challenge);
  for (const status of [202, 503, 202, 200]) {
    const response = await request('/api/auth/device', {}, challenge);
    assert.equal(response.status, status);
    assert.equal(response.headers.has('set-cookie'), status === 200);
  }
  assert.equal(steps.size, 1);
});
void test('cancelling a pending approval does not redeem it or leave the browser cookie behind', async (t) => {
  const { db, session, request } = await setupConsole();
  t.after(() => db.raw.close());
  const challenge = (
    await request('/api/console/device', { login: 'guest' })
  ).headers
    .get('set-cookie')
    ?.split(';')[0];
  assert.ok(challenge);
  const result = await request('/api/auth/device', { cancel: true }, challenge);
  assert.equal(result.status, 200);
  const cookies = result.headers.getSetCookie();
  assert.ok(
    cookies.some(
      (line) => line.includes('gyblos_device=') && line.includes('Max-Age=0'),
    ),
  );
  assert.equal(
    cookies.some((line) => line.includes('session_token=')),
    false,
  );
  assert.ok(await session());
});
void test('each browser action stays bound to its original workspace after a session switch', async (t) => {
  const { db, request, session, calls } = await setupConsole();
  t.after(() => db.raw.close());
  const a = await session();
  const b = await session('guest');
  const key = { name: 'From another tab', limit: 2, external: false };
  assert.equal(
    (await request('/api/console/keys', key, b, '', undefined, '7')).status,
    401,
  );
  for (const [path, body] of [
    ['/api/console/models', undefined],
    ['/api/console/chat', sampleChat],
    ['/api/console/trial', { confirm: true }],
    [
      '/api/console/connections',
      { model: 'test', provider: 'openai', secret: 'synthetic-canary' },
    ],
    ['/api/auth/sign-out', {}],
  ] as const) {
    assert.equal(
      (await request(path, body, b, '', undefined, '7')).status,
      401,
    );
  }
  assert.equal(
    (await request('/api/console/keys', key, a, '', undefined, '')).status,
    401,
  );
  const first = await asMap(
    await request('/api/console/summary', undefined, a),
  );
  const next = await asMap(await request('/api/console/summary', undefined, b));
  assert.equal(first.workspace, '7');
  assert.equal(next.workspace, '8');
  assert.deepEqual(next.keys, []);
  assert.deepEqual(next.connections, []);
  assert.deepEqual(calls, ['start', 'poll', 'start', 'poll']);
});
