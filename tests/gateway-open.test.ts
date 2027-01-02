import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buyerAccess } from '@gyblos/gateway/broker';
import { record } from '@gyblos/gateway/contract';

import { asMap, sampleChat } from './support/gateway';
import { freshSecret, openGateway, sharedSlot } from './support/gateway-open';

const access = '/api/console/device';

void test('public GitHub identities share free inference, never keys, counters, prompts or usage', async (t) => {
  const seen: string[] = [];
  const f = await openGateway(t, async (account, command, body) => {
    seen.push(account.id + '/' + command);
    if (command === 'models')
      return Response.json({
        models: [
          { id: sampleChat.model, trial: false },
          { id: 'welcome', trial: true },
          { id: 'unconfigured', trial: false },
        ],
      });
    assert.deepEqual(body, { ...sampleChat, max_tokens: 512 });
    return Response.json({
      choices: [{ message: { content: 'answer-canary' } }],
      usage: { prompt_tokens: 7, completion_tokens: 12 },
    });
  });
  assert.deepEqual(await asMap(await f.request(access)), {
    multiple: false,
    github: true,
    device: false,
    open: true,
  });
  assert.equal((await f.request(access, {})).status, 403);
  const [a, b] = await Promise.all([f.join(911, 1), f.join(912)]);
  assert.notEqual(a.secret, b.secret);
  const summary = await asMap(await a.consoleCall('summary'));
  assert.equal(summary.shared, true);
  assert.equal(summary.workspace, 'public-911');
  assert.equal(summary.creditsEnabled, false);
  assert.equal(
    (await a.consoleCall('keys/revoke', { id: b.keyId })).status,
    404,
  );
  assert.equal(
    (await a.consoleCall('chat', sampleChat, 'public-912')).status,
    401,
  );
  const catalog = await asMap(await a.api('models'));
  assert.equal(catalog.shared, true);
  assert.equal(catalog.connected, true);
  assert.equal(catalog.loginRequired, false);
  assert.deepEqual(catalog.data, [
    {
      id: sampleChat.model,
      created: 0,
      object: 'model',
      owned_by: 'gyblos',
      funding: 'free',
    },
  ]);
  assert.equal((await a.chat()).status, 200);
  assert.equal((await a.chat()).status, 429);
  assert.equal((await b.chat()).status, 200);
  assert.equal((await b.consoleCall('chat', sampleChat)).status, 200);
  assert.deepEqual(seen, [
    'free-a/models',
    'free-a/chat',
    'free-a/chat',
    'free-a/chat',
  ]);
  const again = await f.signIn(911);
  assert.ok(again);
  const mine = await asMap(
    await f.request('/api/console/summary', undefined, again),
  );
  assert.ok(Array.isArray(mine.recent));
  assert.equal(mine.recent.length, 1);
  const [row] = mine.recent.filter(record);
  assert.equal(row?.keyId, a.keyId);
  assert.equal(row?.input, 7);
  assert.equal(row?.output, 12);
  assert.equal(row?.heldMicros, 0);
  assert.equal(row?.costMicros, null);
  for (const value of [
    a.secret,
    b.keyId,
    b.secret,
    f.slot.secret,
    f.slot.id,
    'untrusted-name',
    'request-canary',
    'answer-canary',
  ])
    assert.ok(!JSON.stringify(mine).includes(value));
  assert.equal(
    (await a.consoleCall('keys/revoke', { id: a.keyId })).status,
    200,
  );
  assert.equal((await a.api('models')).status, 401);
  assert.equal((await b.chat()).status, 200);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) AS n FROM managed_calls').get()?.n,
    0,
  );
});

void test('shared listings accept omitted or zero prices but never label a conflicting rate as free', async (t) => {
  const zero = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
  const models = [
    { id: 'legacy', trial: false },
    { id: 'free', trial: false, prices: zero },
    { id: 'input', trial: false, prices: { ...zero, inputAtomicPerMtok: '1' } },
    {
      id: 'output',
      trial: false,
      prices: { ...zero, outputAtomicPerMtok: '1' },
    },
    {
      id: 'cached',
      trial: false,
      prices: { ...zero, cachedInputAtomicPerMtok: '1' },
    },
    { id: 'missing', trial: false, prices: { outputAtomicPerMtok: '0' } },
    { id: 'welcome', trial: true },
  ];
  const f = await openGateway(t, async () => Response.json({ models }));
  f.env.SHARED_BUYERS = JSON.stringify([
    { ...f.slot, models: models.map((model) => model.id) },
  ]);
  const actor = await f.join(918);
  const catalog = await asMap(await actor.api('models'));
  assert.ok(Array.isArray(catalog.data));
  assert.deepEqual(
    catalog.data.filter(record).map(({ id, funding }) => [id, funding]),
    [
      ['legacy', 'free'],
      ['free', 'free'],
    ],
  );
});

void test('no signup through disabled or invalid pools, no paid routes or shared device grants', async (t) => {
  const f = await openGateway(t);
  const a = await f.join(318);
  assert.equal((await a.consoleCall('trial', { confirm: true })).status, 403);
  assert.equal((await a.consoleCall('credits')).status, 404);
  assert.equal((await a.consoleCall('topups', {})).status, 404);
  assert.equal(
    (
      await a.consoleCall('keys', {
        name: 'spend',
        limit: 1,
        managed: true,
        external: false,
      })
    ).status,
    400,
  );
  for (const model of ['managed/test', 'openrouter/test', 'not-pinned']) {
    const reply = await a.chat({ ...sampleChat, model });
    assert.ok([403, 404].includes(reply.status));
  }
  assert.deepEqual(f.calls, []);
  for (const config of [
    { OPEN_SIGNUP: '0' },
    { CREDITS_ENABLED: '1' },
    { STRIPE_ENABLED: '1' },
  ]) {
    const initial = { ...f.env };
    Object.assign(f.env, config);
    assert.deepEqual(await asMap(await f.request(access)), {
      multiple: false,
      device: false,
    });
    assert.equal((await f.request('/api/console/github', {})).status, 403);
    assert.equal((await a.consoleCall('summary')).status, 401);
    assert.equal((await a.api('models')).status, 401);
    Object.assign(f.env, initial);
  }
  assert.equal(await f.signIn(-1), undefined);
  assert.equal(await f.signIn(1.5), undefined);
});

void test('an unusable pool or missing OAuth secret stops new accounts without locking out existing ones', async (t) => {
  const f = await openGateway(t);
  const a = await f.join(318);
  for (const items of [
    [],
    [f.slot, f.slot],
    [f.slot, { ...f.slot, id: 'free-b' }],
    [sharedSlot('318')],
    [{ ...f.slot, models: ['managed/x'] }],
    [{ ...f.slot, secret: 'short' }],
  ]) {
    f.env.SHARED_BUYERS = JSON.stringify(items);
    assert.deepEqual(await asMap(await f.request(access)), {
      multiple: false,
      github: true,
      device: false,
    });
    assert.equal(await f.signIn(319), undefined);
    assert.ok(await f.signIn(318));
    assert.equal((await a.consoleCall('summary')).status, 200);
    const catalog = await asMap(await a.api('models'));
    assert.equal(catalog.connected, false);
    assert.deepEqual(catalog.data, []);
    assert.equal((await a.chat()).status, 404);
  }
  f.env.GITHUB_CLIENT_SECRET = '';
  assert.deepEqual(await asMap(await f.request(access)), {
    multiple: false,
    device: false,
  });
  assert.equal((await f.request('/api/console/github', {})).status, 403);
  assert.equal((await a.consoleCall('summary')).status, 200);
  assert.equal(f.db.raw.prepare('SELECT count(*) AS n FROM user').get()?.n, 1);
});

void test('closing signup to new accounts keeps existing accounts, while zero still closes every public account', async (t) => {
  const f = await openGateway(t);
  const a = await f.join(521);
  f.env.OPEN_SIGNUP = 'existing';
  assert.deepEqual(await asMap(await f.request(access)), {
    multiple: false,
    github: true,
    device: false,
  });
  assert.equal(await f.signIn(522), undefined);
  assert.ok(await f.signIn(521));
  assert.equal((await a.consoleCall('summary')).status, 200);
  assert.equal((await a.chat()).status, 200);
  assert.equal(f.db.raw.prepare('SELECT count(*) AS n FROM user').get()?.n, 1);
  f.env.OPEN_SIGNUP = '0';
  assert.equal((await a.consoleCall('summary')).status, 401);
  assert.equal((await a.chat()).status, 401);
});

void test('an invitation never hides a public account that has a credit order', async (t) => {
  const f = await openGateway(t);
  const a = await f.join(531);
  const b = await f.join(532);
  f.db.raw
    .prepare(
      "INSERT INTO credit_orders (id,owner,method,cents,created) SELECT 'synthetic',id,'usdc',500,1 FROM user WHERE name='public-531'",
    )
    .run();
  const summary = async (id: number) => {
    const cookie = await f.signIn(id);
    assert.ok(cookie);
    return asMap(await f.request('/api/console/summary', undefined, cookie));
  };
  for (const invite of [{ managedOnly: true }, { secret: freshSecret() }]) {
    f.env.ACCOUNTS = JSON.stringify([
      { login: 'buyer', id: '531', ...invite },
      { login: 'other', id: '532', managedOnly: true },
    ]);
    assert.equal((await summary(531)).workspace, 'public-531');
    assert.equal((await a.consoleCall('summary')).status, 200);
    assert.equal((await a.chat()).status, 200);
    assert.equal((await summary(532)).workspace, '532');
    assert.equal((await b.chat()).status, 401);
  }
  f.env.OPEN_SIGNUP = 'existing';
  assert.equal((await a.chat()).status, 200);
  for (const mode of ['invited', '0']) {
    f.env.OPEN_SIGNUP = mode;
    assert.equal((await a.chat()).status, 401);
  }
});

void test('only slot credentials can pair a shared bridge, with no merchant capacity', async (t) => {
  const { env, slot } = await openGateway(t);
  const line = 'Bearer ' + slot.secret;
  assert.equal(await buyerAccess(env.ACCOUNTS, slot.id, line, env), slot.id);
  assert.equal(await buyerAccess(env.ACCOUNTS, 'free-b', line, env), undefined);
  assert.equal(
    await buyerAccess(env.ACCOUNTS, slot.id, line, env, '1'),
    undefined,
  );
  env.ACCOUNTS = JSON.stringify([
    { login: 'operator', id: '912', secret: slot.secret },
  ]);
  assert.equal(await buyerAccess(env.ACCOUNTS, slot.id, line, env), undefined);
});

void test('an invitation change cannot promote public keys or revive the private keys after removal', async (t) => {
  const f = await openGateway(t);
  const a = await f.join(717);
  const before = await asMap(await a.consoleCall('summary'));
  assert.ok(typeof before.workspace === 'string');
  const invite = { login: 'device', id: '717' };
  f.env.ACCOUNTS = JSON.stringify([{ ...invite, secret: freshSecret() }]);
  assert.equal(await f.signIn(717), undefined);
  assert.equal((await a.api('models')).status, 401);
  f.env.ACCOUNTS = JSON.stringify([{ ...invite, managedOnly: true }]);
  const invited = await f.join(717);
  assert.equal(
    (await invited.consoleCall('chat', sampleChat, before.workspace)).status,
    401,
  );
  assert.equal((await a.consoleCall('summary')).status, 401);
  assert.equal((await invited.chat()).status, 200);
  f.env.ACCOUNTS = '[]';
  assert.equal((await a.consoleCall('chat', sampleChat, '717')).status, 401);
  assert.equal((await invited.api('models')).status, 401);
  assert.equal((await invited.consoleCall('summary')).status, 401);
  assert.equal((await a.chat()).status, 200);
});

void test('two first sign-ins resolve to one account even when the callbacks overlap', async (t) => {
  const f = await openGateway(t);
  const cookies = await Promise.all([f.signIn(714), f.signIn(714)]);
  for (const cookie of cookies) {
    assert.ok(cookie);
    assert.equal(
      (await f.request('/api/console/summary', undefined, cookie)).status,
      200,
    );
  }
  assert.equal(f.db.raw.prepare('SELECT count(*) AS n FROM user').get()?.n, 1);
});

void test('invited shared buyers retain private workspaces and never admit public or device logins', async (t) => {
  const f = await openGateway(t, async (_slot, command) =>
    command === 'models'
      ? Response.json({ models: [{ id: sampleChat.model, trial: false }] })
      : Response.json({
          choices: [{ message: { content: 'test' } }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        }),
  );
  const old = await f.join(611);
  const first = { id: '612', login: 'one', managedOnly: true };
  const second = { id: '613', login: 'two', managedOnly: true };
  const device = { id: '614', login: 'three', secret: freshSecret() };
  f.env.ACCOUNTS = JSON.stringify([first, second, device]);
  f.env.OPEN_SIGNUP = 'invited';
  assert.deepEqual(await asMap(await f.request(access)), {
    multiple: false,
    github: true,
    device: true,
  });
  assert.equal(await f.signIn(611), undefined);
  assert.equal(await f.signIn(614), undefined);
  assert.equal((await old.api('models')).status, 401);
  assert.equal((await old.consoleCall('summary')).status, 401);
  const a = await f.join(612);
  const b = await f.join(613);
  const summary = await asMap(await a.consoleCall('summary'));
  assert.equal(summary.shared, true);
  assert.equal(summary.workspace, first.id);
  assert.equal(summary.creditsEnabled, false);
  const models = await asMap(await a.api('models'));
  assert.equal(models.shared, true);
  assert.equal(models.connected, true);
  assert.equal((await a.chat()).status, 200);
  assert.equal((await b.chat()).status, 200);
  f.env.ACCOUNTS = JSON.stringify([second, device]);
  assert.equal(await f.signIn(612), undefined);
  assert.equal((await a.api('models')).status, 401);
  assert.equal((await a.consoleCall('summary')).status, 401);
  assert.equal((await b.chat()).status, 200);
  assert.equal(
    (await b.consoleCall('keys/revoke', { id: b.keyId })).status,
    200,
  );
  assert.equal((await b.api('models')).status, 401);
});

void test('an invited bridge requires an invited web user and disabled payment switches', async (t) => {
  const { env, slot } = await openGateway(t);
  env.OPEN_SIGNUP = 'invited';
  const bridge = () =>
    buyerAccess(env.ACCOUNTS, slot.id, 'Bearer ' + slot.secret, env);
  assert.equal(await bridge(), undefined);
  env.ACCOUNTS = JSON.stringify([
    { id: '812', login: 'one', secret: freshSecret() },
  ]);
  assert.equal(await bridge(), undefined);
  env.ACCOUNTS = JSON.stringify([
    { id: '811', login: 'two', managedOnly: true },
  ]);
  assert.equal(await bridge(), slot.id);
  for (const key of ['CREDITS_ENABLED', 'STRIPE_ENABLED'] as const) {
    env[key] = '1';
    assert.equal(await bridge(), undefined);
    env[key] = '0';
  }
  env.OPEN_SIGNUP = 'invalid';
  assert.equal(await bridge(), undefined);
});

void test('switching an invited device owner to web OAuth keeps keys and history in one workspace', async (t) => {
  const f = await openGateway(t);
  const account = { login: 'pilot', id: '7' };
  f.env.ACCOUNTS = JSON.stringify([{ ...account, secret: freshSecret() }]);
  f.env.OPEN_SIGNUP = '0';
  const device = await f.session();
  const key = await asMap(
    await f.request(
      '/api/console/keys',
      {
        name: 'device key',
        limit: 2,
        external: false,
      },
      device,
    ),
  );
  assert.ok(typeof key.secret === 'string' && typeof key.id === 'string');
  const ask = () =>
    f.request('/v1/chat/completions', sampleChat, '', String(key.secret));
  const before = await ask();
  assert.equal(before.status, 200);
  const id = before.headers.get('x-request-id');
  assert.ok(id);
  f.env.ACCOUNTS = JSON.stringify([{ ...account, managedOnly: true }]);
  f.env.OPEN_SIGNUP = 'invited';
  assert.equal(await f.signIn(8), undefined);
  const web = await f.join(7);
  const summary = await asMap(await web.consoleCall('summary'));
  assert.equal(summary.shared, true);
  assert.equal(summary.workspace, account.id);
  assert.ok(Array.isArray(summary.recent));
  const [historical] = summary.recent.filter(record);
  assert.equal(historical?.id, id);
  assert.equal(historical?.keyId, key.id);
  assert.equal(historical?.funding, null);
  assert.equal((await ask()).status, 200);
  assert.equal((await ask()).status, 429);
  const updated = await asMap(await web.consoleCall('summary'));
  assert.ok(Array.isArray(updated.recent));
  const rows = updated.recent.filter(record);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.id !== id)?.funding, 'free');
  assert.equal(
    (await web.consoleCall('keys/revoke', { id: key.id })).status,
    200,
  );
  assert.equal(
    (await f.request('/v1/models', undefined, '', key.secret)).status,
    401,
  );
  assert.equal((await web.chat()).status, 200);
});
