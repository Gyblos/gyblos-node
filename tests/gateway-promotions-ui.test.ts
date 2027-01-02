import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as view from '@gyblos/gateway/view';

const free = { id: 'open', owned_by: 'gyblos', funding: 'free' } as const;
const welcome = { id: 'gift', owned_by: 'gyblos', funding: 'welcome' } as const;
const external = {
  id: 'openai/demo',
  owned_by: 'openai',
  funding: 'byok',
} as const;
const paid = {
  id: 'managed/demo',
  owned_by: 'managed',
  funding: 'credits',
  inputMicrosPerMillion: 5,
  outputMicrosPerMillion: 15,
  maxChargeMicros: 10,
} as const;
const workspace = 'public-707';
const account = { workspace, shared: true, promotions: true };
const catalog = {
  shared: true,
  connected: true,
  loginRequired: false,
  data: [welcome, paid, free, external],
};
const eligible = { state: 'eligible', models: [welcome.id] } as const;
const grant = { state: 'granted', remaining: 4_999_997 } as const;

void test('shared promotions fetch eligible models without claiming, then read the balance for the same account', async (t) => {
  let active = false;
  const requests = t.mock.method(
    globalThis,
    'fetch',
    async (path: string, options: RequestInit) => {
      assert.equal(options.method, 'GET');
      assert.equal(options.body, undefined);
      assert.equal(
        new Headers(options.headers).get('x-gyblos-workspace'),
        workspace,
      );
      return Response.json(
        path.endsWith('/trial') ? (active ? grant : eligible) : catalog,
      );
    },
  );
  for (active of [false, true]) {
    const credits: unknown[] = [];
    await view.loadSessionModels(
      account,
      new AbortController().signal,
      () => {},
      (credit) => credits.push(credit),
    );
    assert.deepEqual(credits, [active ? grant : eligible]);
  }
  assert.deepEqual(
    requests.mock.calls.map((call) => call.arguments[0]),
    [
      '/api/console/models',
      '/api/console/trial',
      '/api/console/models',
      '/api/console/trial',
    ],
  );
});

void test('a shared catalog cannot enable a promotion without both explicit summary flags', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ...catalog, promotions: true }),
  );
  for (const summary of [
    { workspace },
    { workspace, promotions: true },
    { workspace, shared: true },
    { ...account, promotions: false },
    { ...account, buyer: false },
  ]) {
    await view.loadSessionModels(
      summary,
      new AbortController().signal,
      () => {},
      (credit) => assert.equal(credit, undefined),
    );
  }
  assert.equal(request.mock.callCount(), 5);
});

void test('a live shared grant exposes welcome models and keeps free inference as the default', () => {
  const visible = view.visibleCatalog(catalog, true, undefined, grant);
  assert.deepEqual(visible.data, [free, welcome, external, paid]);
  for (const unavailable of [
    undefined,
    { state: 'eligible' } as const,
    { state: 'expired' } as const,
    { ...grant, remaining: 0 },
  ]) {
    assert.deepEqual(
      view.visibleCatalog(catalog, true, undefined, unavailable).data,
      [free, external, paid],
    );
  }
  assert.deepEqual(
    view.visibleCatalog({ ...catalog, shared: false }, false).data,
    [welcome, free, external],
  );
  assert.match(
    view.firstRequest('https://api.example.com', visible.data),
    /"model":\s*"open"/,
  );
  assert.match(
    view.firstRequest('https://api.example.com', [welcome]),
    /\/v1\/models/,
  );
});

void test('only active keys show the shared welcome allowance, independently of BYOK or paid scopes', () => {
  const key = { external: 0, managed: 1, revoked: null } as const;
  const both = [free, welcome];
  assert.equal(
    view.keyAccess(key, true, true, grant, both),
    'Free + Welcome + Credits',
  );
  assert.equal(
    view.keyAccess({ ...key, external: 1 }, true, true, grant, both),
    'Free + Welcome + Credits + BYOK',
  );
  assert.equal(
    view.keyAccess({ ...key, revoked: 1 }, true, true, grant),
    'Revoked',
  );
  assert.equal(
    view.keyAccess(key, true, true, { state: 'eligible' }, [free]),
    'Free + Credits',
  );
  assert.equal(
    view.keyAccess(key, true, true, { ...grant, remaining: 0 }, both),
    'Free + Credits',
  );
  assert.equal(view.keyAccess(key, true, false, grant), 'Credits');
  const offered = [free, paid];
  assert.equal(
    view.keyAccess(key, true, true, grant, offered),
    'Free + Credits',
  );
  assert.equal(
    view.keyAccess({ ...key, managed: 0 }, true, true, grant, offered),
    'Free models',
  );
  assert.equal(view.keyAccess(key, true, true, grant, [paid]), 'Credits');
});

void test('a campaign without free offers never advertises free inference on the key or account status', () => {
  const key = { external: 0, revoked: null };
  const connected = { ...key, external: 1 };
  const empty = { ...catalog, data: [external] };
  const active = { ...catalog, data: [welcome, external] };
  assert.equal(
    view.keyAccess(key, true, true, grant, active.data),
    'Welcome credit',
  );
  assert.equal(
    view.keyAccess(connected, true, true, grant, active.data),
    'Welcome + BYOK',
  );
  for (const credit of [
    { state: 'eligible' } as const,
    { ...grant, remaining: 0 },
  ]) {
    assert.equal(
      view.keyAccess(key, true, true, credit, empty.data),
      'No Gyblos models',
    );
    assert.equal(
      view.keyAccess(connected, true, true, credit, empty.data),
      'BYOK',
    );
  }
  assert.equal(
    view.sharedStatus(active.data, grant).label,
    'Welcome models online',
  );
  assert.equal(
    view.sharedStatus(empty.data, { state: 'eligible', models: [welcome.id] })
      .label,
    'Welcome credit available',
  );
  assert.equal(
    view.sharedStatus(empty.data, { ...grant, remaining: 0 }).label,
    'No Gyblos models available',
  );
  assert.equal(
    view.sharedStatus([free, welcome], grant).label,
    'Free models online',
  );
  assert.equal(
    view.sharedStatus([free, paid]).label,
    'Free and paid models online',
  );
  assert.equal(view.sharedStatus([paid]).label, 'Paid models online');
});

void test('an exhausted welcome model does not suggest a top-up, attach a paid limit or retry another model', async (t) => {
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (_path: string, _options: RequestInit) =>
      Response.json(
        { error: { code: 'insufficient_credits' } },
        { status: 402 },
      ),
  );
  await assert.rejects(
    view.playgroundRequest(
      workspace,
      [{ role: 'user', content: 'demo' }],
      welcome,
      new AbortController().signal,
    ),
    (error: Error) => {
      assert.match(error.message, /welcome credit/i);
      assert.doesNotMatch(error.message, /in Credits|top.up/i);
      return true;
    },
  );
  assert.equal(request.mock.callCount(), 1);
  const [path, options] = request.mock.calls[0]?.arguments ?? [];
  assert.equal(path, '/api/console/chat');
  assert.equal(
    new Headers(options?.headers).get('x-gyblos-max-charge-micros'),
    null,
  );
  assert.equal(JSON.parse(String(options?.body)).model, welcome.id);
});
