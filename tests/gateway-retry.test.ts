import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';

import { asMap, sampleChat, setupConsole } from './support/gateway';

void test('an ambiguous provider failure and a local limit each stop SDK retries', async (t) => {
  let attempts = 0;
  const { db, session, request } = await setupConsole({
    upstream: async () => {
      attempts++;
      return Response.json(
        {
          error: {
            code: FREE_EXECUTION_CODES.DAILY_CAP,
            message: 'provider-error-canary',
          },
        },
        { status: 503 },
      );
    },
  });
  t.after(() => db.raw.close());
  const cookie = await session();
  assert.equal(
    (
      await request(
        '/api/console/connections',
        {
          provider: 'openai',
          model: 'external',
          secret: 'synthetic-credential',
        },
        cookie,
      )
    ).status,
    200,
  );
  const key = await asMap(
    await request(
      '/api/console/keys',
      { name: 'No retries', external: true, limit: 1 },
      cookie,
    ),
  );
  assert.ok(typeof key.secret === 'string');
  for (const [status, code] of [
    [502, 'provider_refused'],
    [429, 'limit_reached'],
  ] as const) {
    const res = await request(
      '/v1/chat/completions',
      { ...sampleChat, model: 'openai/external' },
      '',
      key.secret,
    );
    assert.equal(res.status, status);
    assert.equal(res.headers.get('x-should-retry'), 'false');
    assert.deepEqual((await asMap(res)).error, {
      code,
      message: code,
      type: 'gateway_error',
    });
  }
  assert.equal(attempts, 1);
});
void test('only a confirmed local seller token cap becomes a seller limit, without forwarding details', async (t) => {
  const codes = [
    FREE_EXECUTION_CODES.DAILY_CAP,
    FREE_EXECUTION_CODES.BUYER_CAP,
    'other',
  ] as const;
  let code: (typeof codes)[number] = codes[0];
  const { db, session, request } = await setupConsole({
    bridge: async (account, command) => {
      if (command === 'start')
        return Response.json({ userCode: 'DEMO-1234', expiresIn: 900 });
      if (command === 'poll') return Response.json({ accountId: account.id });
      assert.equal(command, 'chat');
      return Response.json(
        { error: { code, message: 'seller-error-canary' } },
        { status: 503 },
      );
    },
  });
  t.after(() => db.raw.close());
  const cookie = await session();
  for (const reason of codes) {
    code = reason;
    const res = await request('/api/console/chat', sampleChat, cookie);
    const safe =
      reason === 'other' ? 'buyer_unavailable' : 'seller_token_limit';
    assert.equal(res.status, reason === 'other' ? 503 : 429);
    assert.equal(res.headers.get('x-should-retry'), 'false');
    assert.ok(res.headers.has('x-request-id'));
    assert.deepEqual((await asMap(res)).error, {
      code: safe,
      message: safe,
      type: 'gateway_error',
    });
  }
});
void test('a provider rate limit stays distinct from the gateway allowance and never falls back', async (t) => {
  const { db, session, request, calls } = await setupConsole({
    upstream: async () => new Response(null, { status: 429 }),
  });
  t.after(() => db.raw.close());
  const cookie = await session();
  assert.equal(
    (
      await request(
        '/api/console/connections',
        {
          provider: 'openrouter',
          model: 'vendor/model',
          secret: 'synthetic-external-key',
        },
        cookie,
      )
    ).status,
    200,
  );
  const res = await request(
    '/api/console/chat',
    { ...sampleChat, model: 'openrouter/vendor/model' },
    cookie,
  );
  assert.equal(res.status, 429);
  assert.deepEqual((await asMap(res)).error, {
    code: 'provider_rate_limited',
    message: 'provider_rate_limited',
    type: 'gateway_error',
  });
  assert.equal(res.headers.get('x-should-retry'), 'false');
  assert.equal(calls.includes('chat'), false);
});
