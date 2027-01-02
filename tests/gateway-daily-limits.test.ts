import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dailyUses } from '@gyblos/gateway/view';

import { sampleChat } from './support/gateway';
import { managedGateway, paidInput } from './support/gateway-managed';

const DAY = 86_400_000;
type Gateway = Awaited<ReturnType<typeof managedGateway>>;

function spent(
  f: Gateway,
  count: number,
  row: { provider: string; funding: string | null; started?: number },
) {
  const user = f.db.raw.prepare('SELECT id FROM user LIMIT 1').get();
  assert.ok(typeof user?.id === 'string');
  const add = f.db.raw.prepare(
    "INSERT INTO requests(id,owner,key_id,provider,model,status,started,funding) VALUES(?,?,'playground',?,'used','ok',?,?)",
  );
  const { provider, funding, started = Date.now() } = row;
  for (let index = 0; index < count; index += 1)
    add.run(
      [provider, String(funding), started, index].join('-'),
      user.id,
      provider,
      started,
      funding,
    );
}

void test('spending every free and welcome request leaves the paid allowance intact', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.issue(true, f.cookie, 250);
  spent(f, 90, { provider: 'gyblos', funding: 'free' });
  spent(f, 30, { provider: 'gyblos', funding: null });
  spent(f, 30, { provider: 'openai', funding: 'byok' });
  spent(f, 100, { provider: 'gyblos', funding: 'welcome' });
  assert.equal((await f.post(key.secret, sampleChat)).status, 429);
  assert.equal((await f.post(key.secret)).status, 200);
  const { limit, paid, days } = await f.summary();
  assert.equal(limit, 250);
  assert.equal(paid, 1);
  assert.ok(Array.isArray(days));
  assert.equal(days.length, 1);
});

void test('spending every paid request leaves free models available until the next UTC day', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.issue(true, f.cookie, 250);
  spent(f, 250, {
    provider: 'managed',
    funding: 'credits',
    started: Date.now() - DAY,
  });
  assert.equal((await f.post(key.secret)).status, 200);
  spent(f, 249, { provider: 'managed', funding: 'credits' });
  const before = await f.balance();
  assert.equal((await f.post(key.secret)).status, 429);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.balance()).availableMicros, before.availableMicros);
  assert.equal((await f.post(key.secret, sampleChat)).status, 200);
});

void test('Playground follows each allowance while an API key keeps one limit for every model', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.issue(true, f.cookie, 2);
  spent(f, 250, { provider: 'gyblos', funding: 'free' });
  const playground = (body: unknown) =>
    f.app.request(
      f.env.ORIGIN + '/api/console/chat',
      {
        method: 'POST',
        headers: {
          cookie: f.cookie,
          origin: f.env.ORIGIN,
          'content-type': 'application/json',
          'x-gyblos-workspace': '7',
          'x-gyblos-console': '1',
          'x-gyblos-reviewed-rates': '[10000000,null,20000000]',
          'x-gyblos-max-charge-micros': '581920',
          'idempotency-key': 'playground-operation',
        },
        body: JSON.stringify(body),
      },
      f.env,
    );
  assert.equal((await playground(sampleChat)).status, 429);
  assert.equal((await playground(paidInput)).status, 200);
  assert.equal((await f.post(key.secret)).status, 200);
  assert.equal((await f.post(key.secret)).status, 200);
  assert.equal((await f.post(key.secret)).status, 429);
});

void test('the console separates paid requests from the free total only where credits are sold', () => {
  assert.deepEqual(dailyUses({ creditsEnabled: true, paid: 37 }, 160), [
    { label: 'Free and external models', used: 123 },
    { label: 'Paid models', used: 37 },
  ]);
  assert.deepEqual(dailyUses({ creditsEnabled: false, paid: 0 }, 160), [
    { used: 160 },
  ]);
});
