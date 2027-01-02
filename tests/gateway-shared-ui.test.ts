import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as view from '@gyblos/gateway/view';

const free = { id: 'demo', owned_by: 'gyblos', funding: 'free' } as const;
const byok = {
  id: 'openai/demo',
  owned_by: 'openai',
  funding: 'byok',
} as const;
const origin = 'https://api.example.com';

void test('sign-in rate limits do not claim a free model is busy', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 'limit_reached' } }, { status: 429 }),
  );
  await assert.rejects(
    view.githubStart(new AbortController().signal),
    (error: Error) => {
      assert.doesNotMatch(error.message, /model is busy/i);
      return true;
    },
  );
});

void test('open signup explicitly requires GitHub and keeps the optional device flow separate', () => {
  for (const device of [true, false]) {
    const options = { multiple: true, open: true, github: true, device };
    assert.deepEqual(view.loginOptions(options), options);
  }
  assert.throws(() => view.loginOptions({ multiple: false, open: true }));
  assert.throws(() =>
    view.loginOptions({ multiple: false, github: true, open: 'true' }),
  );
  assert.deepEqual(view.loginOptions({ multiple: false }), {
    multiple: false,
    github: false,
    device: true,
  });
});

void test('either shared marker suppresses welcome claims and clears stale buyer state even on catalog failure', async (t) => {
  const signal = new AbortController().signal;
  let shared = false;
  let down = false;
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    paths.push(path);
    if (down) throw Error('synthetic outage');
    return Response.json({
      ...(shared && { shared }),
      data: [free],
      connected: true,
      loginRequired: true,
    });
  });
  for (const scenario of ['summary', 'catalog', 'unavailable']) {
    shared = scenario === 'catalog';
    down = scenario === 'unavailable';
    const account = { workspace: 'sample', ...(!shared && { shared: true }) };
    const models: unknown[] = [];
    const credit: unknown[] = [];
    await view.loadSessionModels(
      account,
      signal,
      (value) => models.push(value),
      (value) => credit.push(value),
    );
    assert.deepEqual(paths.splice(0), ['/api/console/models']);
    assert.deepEqual(credit, [undefined]);
    assert.deepEqual(models, [
      {
        shared: true,
        data: down ? [] : [free],
        connected: !down,
        loginRequired: false,
      },
    ]);
  }
});

void test('shared catalog rejects stale welcome entries and lists free models before BYOK and paid ones', () => {
  const models = {
    shared: true,
    connected: true,
    loginRequired: false,
    data: [
      { ...free, id: 'trial', funding: 'welcome' } as const,
      {
        id: 'managed/demo',
        owned_by: 'managed',
        funding: 'credits',
        inputMicrosPerMillion: 1,
        outputMicrosPerMillion: 1,
        maxChargeMicros: 1,
      } as const,
      byok,
      free,
    ],
  };
  const visible = view.visibleCatalog(models, true);
  const paid = models.data[1];
  assert.deepEqual(visible.data, [free, byok, paid]);
  assert.deepEqual(view.visibleCatalog(models, false).data, [free, byok]);
  assert.match(view.firstRequest(origin, visible.data), /"model":\s*"demo"/);
  assert.match(view.firstRequest(origin, [byok]), /\/v1\/models/);
  assert.equal(view.spendAllowed(free), true);
  assert.equal(view.spendAllowed(byok), false);
});

void test('the default shared key covers free models and BYOK remains optional', () => {
  const key = { external: 0, revoked: null };
  assert.equal(view.keyAccess(key, true, true), 'No Gyblos models');
  assert.equal(
    view.keyAccess(key, true, true, undefined, [free]),
    'Free models',
  );
  assert.equal(
    view.keyAccess({ ...key, external: 1 }, true, true, undefined, [free]),
    'Free + BYOK',
  );
  assert.equal(view.keyAccess({ ...key, revoked: 1 }, true, true), 'Revoked');
});

void test('the Playground identifies temporary model capacity and leaves retries to the user', async (t) => {
  let status = 429;
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      {
        error: { code: status === 429 ? 'limit_reached' : 'buyer_unavailable' },
      },
      { status },
    ),
  );
  for (status of [429, 503]) {
    await assert.rejects(
      view.playgroundRequest(
        'demo',
        [{ role: 'user', content: 'test' }],
        free,
        new AbortController().signal,
      ),
      /busy/i,
    );
  }
  assert.equal(requests.mock.callCount(), 2);
});
