import assert from 'node:assert/strict';
import test from 'node:test';

import * as view from '@gyblos/gateway/view';

void test('only explicitly configured GitHub sign-in bypasses the device flow', () => {
  assert.deepEqual(view.loginOptions({ multiple: true }), {
    github: false,
    device: true,
    multiple: true,
  });
  assert.deepEqual(view.loginOptions({ multiple: true, github: true }), {
    github: true,
    device: false,
    multiple: true,
  });
  assert.deepEqual(
    view.loginOptions({ multiple: false, github: true, device: true }),
    { github: true, device: true, multiple: false },
  );
  assert.throws(() => view.loginOptions({ multiple: false, device: false }));
  assert.throws(() => view.loginOptions({ multiple: true, github: 'yes' }));
});

void test('web sign-in posts no username and accepts only a GitHub authorization URL', async (t) => {
  const target =
    'https://github.com/login/oauth/authorize?client_id=demo&state=example';
  let reply: unknown = { url: target };
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (_path: string, _options: RequestInit) => Response.json(reply),
  );
  const signal = new AbortController().signal;
  assert.equal(await view.githubStart(signal), target);
  const [path, options] = request.mock.calls[0]?.arguments ?? [];
  assert.equal(path, '/api/console/github');
  assert.equal(options?.method, 'POST');
  assert.equal(options?.body, '{}');
  assert.equal(options?.redirect, 'manual');
  assert.equal(options?.credentials, 'same-origin');
  assert.equal(
    new Headers(options?.headers).has('x-gyblos-consent-revision'),
    false,
  );
  assert.equal(await view.githubStart(signal, 'visible-choice'), target);
  const marked = request.mock.calls[1]?.arguments[1];
  assert.equal(
    new Headers(marked?.headers).get('x-gyblos-consent-revision'),
    'visible-choice',
  );
  assert.equal(marked?.body, '{}');
  for (const url of [
    'http://github.com/login/oauth/authorize?client_id=demo',
    'https://example.invalid/login/oauth/authorize?client_id=demo',
    'https://github.com/login/device?client_id=demo',
    'https://example.invalid@github.com/login/oauth/authorize?client_id=demo',
    target + '#other',
    '',
    1,
  ]) {
    reply = { url };
    await assert.rejects(view.githubStart(signal));
  }
});

void test('an account without a buyer loads its catalog without requesting a welcome credit', async (t) => {
  const response = {
    buyer: false,
    data: [],
    connected: false,
    loginRequired: false,
  };
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (_path: string, _options: RequestInit) => Response.json(response),
  );
  const outputs: unknown[] = [];
  await view.loadSessionModels(
    { workspace: 'demo', buyer: false },
    new AbortController().signal,
    (value) => outputs.push(value),
    (value) => outputs.push(value),
  );
  assert.equal(request.mock.callCount(), 1);
  const [path, options] = request.mock.calls[0]?.arguments ?? [];
  assert.equal(path, '/api/console/models');
  assert.equal(new Headers(options?.headers).get('x-gyblos-workspace'), 'demo');
  assert.ok(outputs.includes(undefined));
  assert.deepEqual(outputs.find(Boolean), response);
});

void test('the existing device flow still loads the buyer catalog and trial', async (t) => {
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (path: string, _options: RequestInit) =>
      Response.json(
        path.endsWith('/trial')
          ? { state: 'disabled' }
          : { data: [], connected: true, loginRequired: false },
      ),
  );
  const outputs: unknown[] = [];
  await view.loadSessionModels(
    { workspace: 'demo' },
    new AbortController().signal,
    (value) => outputs.push(value),
    (value) => outputs.push(value),
  );
  assert.deepEqual(request.mock.calls.map((call) => call.arguments[0]).sort(), [
    '/api/console/models',
    '/api/console/trial',
  ]);
  assert.equal(outputs.length, 2);
});

void test('only whole nonnegative microdollars reach the welcome balance display', async (t) => {
  let remaining = 0;
  t.mock.method(globalThis, 'fetch', async (path: string) =>
    Response.json(
      path.endsWith('/trial')
        ? { state: 'granted', remaining }
        : { data: [], connected: true, loginRequired: false },
    ),
  );
  for (remaining of [0, 1, 9_999_744, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const balances: unknown[] = [];
    await view.loadSessionModels(
      { workspace: 'demo', buyer: true },
      new AbortController().signal,
      () => {},
      (credit) => balances.push(credit?.remaining),
    );
    const valid = Number.isSafeInteger(remaining) && remaining >= 0;
    assert.deepEqual(balances, [valid ? remaining : undefined]);
  }
});

const paid = {
  id: 'managed/qwen',
  owned_by: 'managed',
  funding: 'credits',
  inputMicrosPerMillion: 10,
  outputMicrosPerMillion: 20,
  maxChargeMicros: 1,
} as const;
const external = {
  id: 'openai/demo',
  owned_by: 'openai',
  funding: 'byok',
} as const;
const free = { id: 'llama', owned_by: 'gyblos', funding: 'free' } as const;

void test('a gateway-only workspace filters stale free listings and keeps paid and BYOK models', () => {
  const catalog = {
    connected: false,
    loginRequired: true,
    buyer: false,
    data: [free, paid, external],
  };
  assert.deepEqual(view.visibleCatalog(catalog, true).data, [paid, external]);
  assert.deepEqual(view.visibleCatalog(catalog, false).data, [external]);
  assert.deepEqual(
    view.visibleCatalog({ ...catalog, buyer: undefined }, true, false).data,
    [paid, external],
  );
});

void test('the gateway-only starter command requires a live key with a matching scope and never spends', () => {
  const managed = { revoked: null, managed: 1, external: 0 } as const;
  const byok = { revoked: null, managed: 0, external: 1 } as const;
  assert.equal(view.firstScope([managed], [paid]).ready, true);
  assert.equal(view.firstScope([byok], [external]).ready, true);
  assert.equal(view.firstScope([managed], [external]).ready, false);
  assert.equal(view.firstScope([byok], [paid]).ready, false);
  assert.equal(
    view.firstScope([{ ...managed, revoked: 1 }], [paid]).ready,
    false,
  );
  assert.equal(view.firstScope([], [paid, external]).ready, false);
  assert.equal(view.firstScope([managed, byok], []).ready, false);
  assert.match(
    view.firstRequest('https://api.example.com', [paid, external]),
    /\/v1\/models /,
  );
});

void test('key labels never imply buyer access in a gateway-only workspace', () => {
  const base = { external: 0, revoked: null };
  assert.equal(view.keyAccess(base, false), 'No chat access');
  assert.equal(view.keyAccess({ ...base, external: 1 }, false), 'BYOK');
  assert.equal(view.keyAccess({ ...base, managed: 1 }, false), 'Credits');
  assert.equal(
    view.keyAccess({ ...base, managed: 1, external: 1 }, false),
    'Credits + BYOK',
  );
  assert.equal(view.keyAccess({ ...base, revoked: 2 }, false), 'Revoked');
  assert.equal(view.keyAccess(base), 'Gyblos only');
});

void test('open sign-in can offer analytics without allowing a device-only signup', () => {
  const options = {
    github: true,
    open: true,
    analytics: true,
    multiple: false,
  };
  assert.deepEqual(view.loginOptions(options), { ...options, device: false });
  assert.throws(() =>
    view.loginOptions({
      open: true,
      analytics: true,
      multiple: false,
      device: true,
    }),
  );
});

void test('activity distinguishes promotional from paid usage and preserves unclassified requests', () => {
  assert.equal(view.fundingLabel('free'), 'Free');
  assert.equal(view.fundingLabel('welcome'), 'Welcome credit');
  assert.equal(view.fundingLabel('credits'), 'Account credits');
  assert.equal(view.fundingLabel('byok'), 'BYOK');
  assert.equal(view.fundingLabel(null), 'Unknown');
  assert.equal(view.fundingLabel(undefined), 'Unknown');
});
