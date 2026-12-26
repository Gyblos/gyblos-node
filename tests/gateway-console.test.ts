import assert from 'node:assert/strict';
import test from 'node:test';

import { asMap, sampleChat, setupConsole } from './support/gateway';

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
void test('create, use, measure and immediately revoke a real Better Auth key without exposing secrets or crossing accounts', async (t) => {
  const { db, request, session, calls } = await setupConsole();
  t.after(() => db.raw.close());
  const a = await session();
  const b = await session('guest');
  const create = await request(
    '/api/console/keys',
    { name: 'My first key', limit: 5, external: false },
    a,
  );
  assert.equal(create.status, 201);
  const key = await asMap(create);
  assert.ok(typeof key.secret === 'string' && key.secret.startsWith('gyb_'));
  assert.equal(
    (await request('/v1/models', undefined, '', key.secret)).status,
    200,
  );
  assert.equal(
    (await request('/v1/chat/completions', sampleChat, '', key.secret)).status,
    200,
  );
  const stats = await asMap(
    await request('/api/console/summary', undefined, a),
  );
  assert.ok(Array.isArray(stats.recent));
  assert.ok(Array.isArray(stats.days));
  assert.equal(stats.days.length, 1);
  assert.equal(
    stats.days[0].day,
    Math.floor(Number(stats.recent[0].started) / 86400000) * 86400000,
  );
  assert.equal(stats.days[0].total, 1);
  assert.ok(Array.isArray(stats.byKey));
  assert.equal(stats.byKey.length, 1);
  assert.equal(stats.byKey[0].name, 'My first key');
  assert.equal(stats.byKey[0].keyId, key.id);
  assert.equal(stats.byKey[0].success, 1);
  assert.equal(stats.byKey[0].ttft, null);
  assert.equal(stats.byKey[0].input, 7);
  assert.equal(stats.byKey[0].output, 12);
  assert.equal(stats.recent[0].input, 7);
  assert.equal(stats.recent[0].output, 12);
  assert.ok(!JSON.stringify(stats).includes('canary'));
  assert.ok(!JSON.stringify(stats).includes(key.secret));
  const guest = await asMap(
    await request('/api/console/summary', undefined, b),
  );
  assert.deepEqual(guest.keys, []);
  assert.deepEqual(guest.recent, []);
  assert.deepEqual(guest.byKey, []);
  assert.deepEqual(guest.byModel, []);
  assert.equal(
    (await request('/api/console/keys/revoke', { id: key.id }, b)).status,
    404,
  );
  assert.equal(
    (await request('/api/console/keys/revoke', { id: key.id }, a)).status,
    200,
  );
  assert.equal(
    (await request('/v1/chat/completions', sampleChat, '', key.secret)).status,
    401,
  );
  assert.equal(calls.filter((c) => c === 'chat').length, 1);
  assert.ok(
    !JSON.stringify(db.raw.prepare('select * from apikey').all()).includes(
      key.secret,
    ),
  );
  assert.ok(
    !JSON.stringify(db.raw.prepare('select * from requests').all()).includes(
      'canary',
    ),
  );
});
void test('concurrent requests cannot exceed the configured daily request ceiling', async (t) => {
  const { db, request, session } = await setupConsole();
  t.after(() => db.raw.close());
  const key = await asMap(
    await request(
      '/api/console/keys',
      { name: 'Limited', limit: 1, external: false },
      await session(),
    ),
  );
  assert.equal(typeof key.secret, 'string');
  const replies = await Promise.all(
    Array.from({ length: 10 }, () =>
      request('/v1/chat/completions', sampleChat, '', String(key.secret)),
    ),
  );
  assert.equal(replies.filter((r) => r.status === 200).length, 1);
  assert.equal(replies.filter((r) => r.status === 429).length, 9);
});
void test('BYOK keys are scoped to a single owner, isolated from the buyer, encrypted and removable', async (t) => {
  const sent: Request[] = [];
  const { db, request, session, calls } = await setupConsole({
    upstream: async (req) => {
      sent.push(req);
      return Response.json({
        choices: [{ message: { content: 'hi' } }],
        usage: { prompt_tokens: 2, completion_tokens: 3 },
      });
    },
  });
  t.after(() => db.raw.close());
  const a = await session();
  const secret = 'canary-provider-external-secret';
  assert.equal(
    (
      await request(
        '/api/console/connections',
        { provider: 'openrouter', model: 'vendor/model', secret },
        a,
      )
    ).status,
    200,
  );
  assert.ok(
    !JSON.stringify(db.raw.prepare('select * from connections').all()).includes(
      secret,
    ),
  );
  const chat = { ...sampleChat, model: 'openrouter/vendor/model' };
  const makeKey = async (external: boolean, cookie: string) =>
    String(
      (
        await asMap(
          await request(
            '/api/console/keys',
            { name: 'App', limit: 5, external },
            cookie,
          ),
        )
      ).secret,
    );
  const key = await makeKey(true, a);
  assert.equal(
    (await request('/v1/chat/completions', chat, '', await makeKey(false, a)))
      .status,
    403,
  );
  assert.equal(
    (
      await request(
        '/v1/chat/completions',
        chat,
        '',
        await makeKey(true, await session('guest')),
      )
    ).status,
    404,
  );
  assert.equal(
    (await request('/v1/chat/completions', chat, '', key)).status,
    200,
  );
  assert.equal(sent[0]?.headers.get('authorization'), 'Bearer ' + secret);
  assert.equal(
    (await asMap(new Response(sent[0]?.body))).model,
    'vendor/model',
  );
  assert.equal(
    (
      await request(
        '/api/console/connections/delete',
        { provider: 'openrouter' },
        a,
      )
    ).status,
    200,
  );
  assert.equal(
    (await request('/v1/chat/completions', chat, '', key)).status,
    404,
  );
  assert.equal(sent.length, 1);
  assert.ok(!calls.includes('chat'));
});
