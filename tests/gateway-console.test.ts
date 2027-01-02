import assert from 'node:assert/strict';
import test from 'node:test';

import { asMap, sampleChat, setupConsole } from './support/gateway';

void test('a model states its funding in the authenticated catalog even when the credit service is unavailable', async (t) => {
  const { db, request, session } = await setupConsole({
    bridge: async (a, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 900 });
      if (command === 'poll') return Response.json({ accountId: a.id });
      if (command === 'models')
        return Response.json({
          models: [
            { id: 'qwen3-0.6b', trial: false },
            { id: 'kimi-k3', trial: true },
            {
              id: 'premature-discount',
              trial: true,
              prices: {
                inputAtomicPerMtok: '1000',
                outputAtomicPerMtok: '2000',
                cachedInputAtomicPerMtok: '0',
              },
            },
            { id: 'unknown' },
          ],
        });
      return Response.json({}, { status: 503 });
    },
  });
  t.after(() => db.raw.close());
  const cookie = await session();
  assert.equal(
    (await request('/api/console/trial', undefined, cookie)).status,
    503,
  );
  const result = await asMap(
    await request('/api/console/models', undefined, cookie),
  );
  assert.deepEqual(result.data, [
    {
      id: 'qwen3-0.6b',
      owned_by: 'gyblos',
      object: 'model',
      created: 0,
      funding: 'free',
    },
    {
      id: 'kimi-k3',
      owned_by: 'gyblos',
      object: 'model',
      created: 0,
      funding: 'welcome',
    },
  ]);
});
void test('a buyer outage keeps external models available and only an expired buyer requests GitHub reauthentication', async (t) => {
  let status = 503;
  const { db, request, session } = await setupConsole({
    bridge: async (account, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'ABCD-1234', expiresIn: 600 });
      if (command === 'poll') return Response.json({ accountId: account.id });
      return Response.json({}, { status });
    },
  });
  t.after(() => db.raw.close());
  const cookie = await session();
  const connect = await request(
    '/api/console/connections',
    { provider: 'openai', model: 'example', secret: 'synthetic-canary' },
    cookie,
  );
  assert.ok(connect.ok);
  for (const code of [503, 401]) {
    status = code;
    const list = await asMap(
      await request('/api/console/models', undefined, cookie),
    );
    assert.equal(list.connected, false);
    assert.equal(list.loginRequired, code === 401);
    assert.deepEqual(list.data, [
      {
        id: 'openai/example',
        object: 'model',
        owned_by: 'openai',
        funding: 'byok',
        created: 0,
      },
    ]);
    const expected =
      code === 401 ? 'buyer_login_required' : 'buyer_unavailable';
    for (const [path, body] of [
      ['/api/console/trial', undefined],
      ['/api/console/chat', sampleChat],
    ] as const) {
      const response = await request(path, body, cookie);
      assert.equal(response.status, 503);
      const problem = await asMap(response);
      assert.deepEqual(problem.error, {
        message: expected,
        type: 'gateway_error',
        code: expected,
      });
    }
  }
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
