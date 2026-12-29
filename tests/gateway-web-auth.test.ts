import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { buyerAccess } from '@gyblos/gateway/broker';
import {
  parseAccounts,
  parseInvitations,
  record,
} from '@gyblos/gateway/contract';
import worker from '@gyblos/gateway/worker';
import { EVENT } from '@gyblos/sdk-analytics';

import { asMap, sampleChat, setupConsole } from './support/gateway';
import { listing, summaryPath } from './support/gateway-managed';

const member = { id: '472', login: 'pilot', managedOnly: true };
const direct = '/api/console/github';
const callback = '/api/auth/github/callback';
const device = '/api/console/device';

void test('GitHub web invitations never allocate a bridge identity or a shared invitation secret', async () => {
  const dedicated = {
    login: 'guest',
    id: '7',
    secret: randomBytes(32).toString('hex'),
  };
  const input = JSON.stringify([member, dedicated]);
  assert.deepEqual(parseAccounts(input), [dedicated]);
  assert.deepEqual(parseInvitations(input), [member, dedicated]);
  assert.equal(await buyerAccess(input, '472', 'Bearer undefined'), undefined);
  for (const extra of [
    member,
    { ...member, id: '7', login: 'other' },
    { ...member, login: 'new', id: '3', managedOnly: 1 },
    { ...dedicated, managedOnly: true, id: '6', login: 'other' },
  ])
    assert.throws(() =>
      parseInvitations(JSON.stringify([member, dedicated, extra])),
    );
});

void test('the Worker limits web login attempts and discards expired authorization state', async (t) => {
  const f = await web(t);
  const attempts: string[] = [];
  const bindings = {
    ...f.env,
    HOSTS: { getByName: () => assert.fail('no buyer') },
    ASSETS: { fetch: () => assert.fail('no assets') },
    LOGIN_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        attempts.push(key);
        return { success: false };
      },
    },
  };
  for (const [path, method] of [
    [direct, 'POST'],
    [callback, 'GET'],
  ] as const) {
    const response = await worker.fetch(
      new Request(f.env.ORIGIN + path, { method }),
      bindings,
    );
    assert.equal(response.status, 429);
  }
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0], attempts[1]);
  await f.start();
  const count = () =>
    f.db.raw.prepare('SELECT count(*) AS n FROM verification').get()?.n;
  assert.equal(count(), 1);
  f.db.raw.prepare('UPDATE verification SET expires_at=?').run(Date.now() - 1);
  await worker.scheduled({}, bindings);
  assert.equal(count(), 0);
});

async function web(t: TestContext, pending?: Promise<unknown>[]) {
  const id = randomBytes(10).toString('hex');
  const secret = randomBytes(24).toString('hex');
  const token = randomBytes(24).toString('hex');
  const code = randomBytes(20).toString('hex');
  const sent: string[] = [];
  const flow = { account: 472, scope: '', challenge: '' };
  const f = await setupConsole({
    waitUntil: (task) => pending?.push(task),
    upstream: async (request) => {
      sent.push(new URL(request.url).pathname);
      assert.equal(request.redirect, 'error');
      if (request.url === 'https://github.com/login/oauth/access_token') {
        const data = new URLSearchParams(await request.text());
        assert.equal(request.method, 'POST');
        assert.equal(data.get('client_id'), id);
        assert.equal(data.get('client_secret'), secret);
        assert.equal(data.get('code'), code);
        assert.equal(
          data.get('redirect_uri'),
          'https://gateway.example.com' + callback,
        );
        const verifier = data.get('code_verifier');
        assert.ok(verifier);
        assert.equal(
          createHash('sha256').update(verifier).digest('base64url'),
          flow.challenge,
        );
        return Response.json({
          access_token: token,
          token_type: 'bearer',
          scope: flow.scope,
        });
      }
      assert.equal(request.url, 'https://api.github.com/user');
      assert.equal(request.headers.get('authorization'), 'Bearer ' + token);
      return Response.json({
        id: flow.account,
        login: 'pilot',
        email: 'outside@example.invalid',
      });
    },
  });
  t.after(() => f.db.raw.close());
  Object.assign(f.env, {
    ACCOUNTS: JSON.stringify([member]),
    GITHUB_CLIENT_ID: id,
    GITHUB_CLIENT_SECRET: secret,
    CREDITS_ENABLED: '1',
    MANAGED_BUYERS: JSON.stringify([listing()]),
  });
  async function start(visit = '') {
    const response = await f.request(direct, {}, visit);
    assert.equal(response.status, 200);
    const body = await asMap(response);
    assert.equal(typeof body.url, 'string');
    const url = new URL(String(body.url));
    assert.equal(
      url.origin + url.pathname,
      'https://github.com/login/oauth/authorize',
    );
    assert.equal(url.searchParams.get('redirect_uri'), f.env.ORIGIN + callback);
    assert.equal(url.searchParams.get('client_id'), id);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(!url.searchParams.get('scope'));
    flow.challenge = url.searchParams.get('code_challenge') ?? '';
    const state = url.searchParams.get('state');
    assert.ok(state && state.length >= 20);
    assert.ok(!JSON.stringify(body).includes(secret));
    const cookies = response.headers.getSetCookie();
    assert.ok(cookies.length);
    const cookie = cookies.map((line) => line.split(';')[0]).join('; ');
    return { cookie: visit ? visit + '; ' + cookie : cookie, state };
  }
  function finish(ticket: { cookie: string; state: string }, extra = '') {
    return f.app.request(
      f.env.ORIGIN +
        callback +
        '?' +
        new URLSearchParams({ code, state: ticket.state }) +
        extra,
      { headers: { cookie: ticket.cookie } },
      f.env,
    );
  }
  return { ...f, start, finish, code, secret, token, sent, flow };
}

void test('a GitHub web invite reaches keys, managed catalog and BYOK without a buyer process', async (t) => {
  const f = await web(t);
  assert.deepEqual(await asMap(await f.request(device)), {
    multiple: false,
    github: true,
    device: false,
  });
  assert.equal((await f.request(device, { login: 'pilot' })).status, 403);
  const ticket = await f.start();
  const logged = await f.finish(ticket);
  assert.equal(logged.status, 302);
  assert.equal(
    new URL(logged.headers.get('location') ?? '', f.env.ORIGIN).href,
    f.env.ORIGIN + '/',
  );
  const cookie = logged.headers
    .getSetCookie()
    .find((value) => value.includes('session_token='))
    ?.split(';')[0];
  assert.ok(cookie);
  const summary = await asMap(await f.request(summaryPath, undefined, cookie));
  assert.equal(summary.workspace, '472');
  assert.equal(summary.buyer, false);
  const api = await f.request(
    '/api/console/keys',
    { name: 'Tools', limit: 10, managed: true, external: true },
    cookie,
    '',
    f.env.ORIGIN,
    '472',
  );
  assert.equal(api.status, 201);
  const { secret } = await asMap(api);
  assert.ok(typeof secret === 'string');
  const connection = await f.request(
    '/api/console/connections',
    {
      model: 'qwen',
      provider: 'openrouter',
      secret: randomBytes(24).toString('hex'),
      confirm: true,
    },
    cookie,
    '',
    f.env.ORIGIN,
    '472',
  );
  assert.equal(connection.status, 200);
  const listing = await asMap(
    await f.request('/v1/models', undefined, '', secret),
  );
  assert.equal(listing.buyer, false);
  assert.ok(Array.isArray(listing.data));
  assert.deepEqual(
    listing.data.filter(record).map((item) => item.id),
    ['managed/first', 'openrouter/qwen'],
  );
  assert.equal(
    (await f.request('/v1/chat/completions', sampleChat, '', secret)).status,
    404,
  );
  assert.equal(
    (
      await f.request(
        '/api/console/trial',
        undefined,
        cookie,
        '',
        f.env.ORIGIN,
        '472',
      )
    ).status,
    403,
  );
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.sent, ['/login/oauth/access_token', '/user']);
  for (const value of [f.secret, f.token, f.code, 'outside@example.invalid'])
    assert.ok(!f.db.dump().includes(value));
  f.env.ACCOUNTS = JSON.stringify([{ ...member, id: '331' }]);
  assert.equal((await f.request(summaryPath, undefined, cookie)).status, 401);
  assert.equal(
    (await f.request('/v1/models', undefined, '', secret)).status,
    401,
  );
});

void test('GitHub callback consumes the browser state, rejects replay, unrelated identities and extra scopes', async (t) => {
  const f = await web(t);
  async function failed(response: Response) {
    assert.equal(response.status, 302);
    assert.equal(
      new URL(response.headers.get('location') ?? '', f.env.ORIGIN).href,
      f.env.ORIGIN + '/?github=failed',
    );
    assert.ok(
      !response.headers
        .getSetCookie()
        .some((v) => v.includes('session_token=')),
    );
    assert.ok(!(await response.text()).includes(f.code));
  }
  const first = await f.start();
  await failed(await f.finish({ ...first, cookie: '' }));
  await failed(await f.finish(first, '&state=other'));
  assert.deepEqual(f.sent, []);
  const current = await f.start();
  assert.ok(
    (await f.finish(current)).headers
      .getSetCookie()
      .some((v) => v.includes('session_token=')),
  );
  await failed(await f.finish(current));
  assert.equal(f.sent.length, 2);
  f.flow.account = 33;
  await failed(await f.finish(await f.start()));
  f.flow.account = 472;
  f.flow.scope = 'repo';
  await failed(await f.finish(await f.start()));
  assert.equal(
    (await f.request(direct, { redirect: 'https://example.test' })).status,
    400,
  );
  Object.assign(f.env, { GITHUB_CLIENT_SECRET: undefined });
  assert.ok((await f.request(direct, {})).status >= 400);
  assert.equal(f.calls.length, 0);
});

void test('web OAuth attributes only completed consented flows and does not double count a callback', async (t) => {
  const tasks: Promise<unknown>[] = [];
  const f = await web(t, tasks);
  Object.assign(f.env, {
    PRODUCT_ANALYTICS: '1',
    ANALYTICS_ACCOUNTS: '["472"]',
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
    ANALYTICS_EVENTS: { submit: async () => true },
    ANALYTICS_FACTS: {
      submitBatch: async () => true,
      forget: async () => true,
    },
  });
  const consent = await f.request('/api/console/analytics/consent', {
    enabled: true,
  });
  const cookie = consent.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  const abandoned = await f.start(cookie);
  const ticket = await f.start(cookie);
  await Promise.all(tasks);
  assert.notEqual(abandoned.state, ticket.state);
  assert.equal((await f.finish(ticket)).status, 302);
  await f.finish(ticket);
  await Promise.all(tasks);
  const db = f.db.raw;
  const completed = db
    .prepare(
      'SELECT count(*) attempts,count(completed) ok,sum(registered) added FROM product_logins',
    )
    .get();
  assert.deepEqual({ ...completed }, { attempts: 2, ok: 1, added: 1 });
  assert.deepEqual(
    db
      .prepare('SELECT name FROM product_deliveries')
      .all()
      .map((row) => row.name)
      .sort(),
    [EVENT.VISIT, EVENT.SESSION].sort(),
  );
});

void test('a declined callback is a hint for its consented visit, never a session or a stored query', async (t) => {
  const tasks: Promise<unknown>[] = [];
  const f = await web(t, tasks);
  Object.assign(f.env, {
    PRODUCT_ANALYTICS: '1',
    ANALYTICS_ACCOUNTS: '["472"]',
    ANALYTICS_LIMITER: { limit: async () => ({ success: true }) },
    ANALYTICS_EVENTS: { submit: async () => true },
    ANALYTICS_FACTS: {
      submitBatch: async () => true,
      forget: async () => true,
    },
  });
  const privacy = '/api/console/analytics/consent';
  const visit = async () => {
    const reply = await f.request(privacy, { enabled: true });
    const cookie = reply.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    return cookie;
  };
  const first = await visit();
  const other = await visit();
  const declined = await f.start(first);
  const attempt = await f.start(other);
  await Promise.all(tasks);
  const hint = async (cookie: string) => {
    const params = new URLSearchParams({
      state: declined.state,
      error: 'access_denied',
      error_description: 'never-store-canary',
    });
    const result = await f.app.request(
      f.env.ORIGIN + callback + '?' + params,
      { headers: { cookie } },
      f.env,
    );
    assert.equal(result.status, 302);
    await Promise.all(tasks);
  };
  await hint(declined.cookie.replace(first, other));
  const rows = () =>
    f.db.raw
      .prepare('SELECT reason FROM product_exits ORDER BY rowid')
      .all()
      .map((row) => row.reason);
  assert.deepEqual(rows(), []);
  await hint(declined.cookie);
  await hint(declined.cookie);
  assert.deepEqual(rows(), ['declined']);
  assert.deepEqual(f.sent, []);
  await f.finish(attempt, '&state=invalid');
  await Promise.all(tasks);
  assert.deepEqual(rows(), ['declined', 'failed']);
  assert.equal(
    f.db.raw
      .prepare(
        'SELECT count(*) n FROM product_logins WHERE completed IS NOT NULL',
      )
      .get()?.n,
    0,
  );
  const { revision } = await asMap(await f.request(privacy, undefined, first));
  await f.request(privacy, { enabled: false, revision }, first);
  assert.deepEqual(rows(), ['failed']);
});
