import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  BUYER_FAILOVER,
  type BuyerFailover,
} from '@gyblos/buyer/selection-config';

import { modelId } from './channel-qwen-engine';
import { ollamaPool } from './gateway-ollama-host';
import {
  account,
  beginText,
  object,
  trackTrialKey,
  verifyPoolUsage,
  type PoolRow,
} from './gateway-workerd-client';

async function localPool(
  t: TestContext,
  resources: AsyncDisposableStack,
  capacity: 1 | 2,
  failover: BuyerFailover = BUYER_FAILOVER.SAFE,
) {
  const { edge, github, calls, progress, measured } = await ollamaPool(
    t,
    resources,
    capacity,
    failover,
    [213],
  );
  const create = async () =>
    trackTrialKey(resources, await account(edge, github, 213, false, '213'));
  const a = await create();
  const b = await create();
  assert.notEqual(a.keyId, b.keyId);
  const socket = await edge.unsafeGetDirectURL();
  const begin = (owner: typeof a) =>
    beginText(socket, owner, resources, {
      model: modelId,
      messages: [
        {
          role: 'user',
          content:
            'List integers 1 through 500 in ascending order. Put a comma and a space between each pair. Include no explanation.',
        },
      ],
      max_tokens: 256,
    });
  async function released() {
    const end = Date.now() + 10000;
    while (progress().active && Date.now() < end) await delay(25);
    assert.deepEqual(progress(), { active: 0, peak: capacity, cancelled: 1 });
  }
  async function finish(...requests: PoolRow[]) {
    assert.equal(calls.length, 3);
    await verifyPoolUsage(a, b, requests);
    const db = await edge.getD1Database('DB');
    for (const table of ['credit_ledger', 'credit_orders', 'managed_calls'])
      assert.equal(
        await db.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'),
        0,
      );
    github.check();
    t.diagnostic(
      JSON.stringify({ ...progress(), complete: measured.length, measured }),
    );
  }
  return { a, b, begin, released, finish, progress, measured, calls };
}

void test(
  'two keys in one invited workspace share one Iroh seller with two local Qwen generations and one disconnect',
  { timeout: 120000 },
  async (t) => {
    await using resources = new AsyncDisposableStack();
    const { a, b, begin, released, finish, progress, measured } =
      await localPool(t, resources, 2);
    const [first, second] = await Promise.all([begin(a), begin(b)]);
    assert.notEqual(first.id, second.id);
    assert.equal(progress().active, 2);
    const survivor = second.finish();
    first.cancel();
    const tokens = await survivor;
    await released();
    assert.equal(measured.length, 1);
    assert.ok(tokens.output > 100);
    assert.deepEqual(tokens, measured[0]);
    const next = await begin(a);
    const replacement = await next.finish();
    assert.equal(measured.length, 2);
    assert.deepEqual(replacement, measured[1]);
    await finish(
      [first.id, a, 'cancelled'],
      [second.id, b, 'ok', tokens],
      [next.id, a, 'ok', replacement],
    );
  },
);

for (const failover of [BUYER_FAILOVER.SAFE, BUYER_FAILOVER.NEVER])
  void test(
    'one busy Iroh seller returns 429 before cancellation and accepts a replacement with failover ' +
      failover,
    { timeout: 120000 },
    async (t) => {
      await using resources = new AsyncDisposableStack();
      const { a, b, begin, released, finish, progress, measured, calls } =
        await localPool(t, resources, 1, failover);
      const first = await begin(a);
      const denied = await b.ask({
        model: modelId,
        messages: [{ role: 'user', content: 'Count from 1 to 25.' }],
        max_tokens: 60,
      });
      assert.equal(new Set(calls.map((x) => x.slot)).size, 2);
      assert.deepEqual(
        calls.map((x) => x.status),
        [200, 429],
      );
      const refusal = await object(denied, 429);
      assert.deepEqual(refusal.error, {
        type: 'gateway_error',
        code: 'limit_reached',
        message: 'limit_reached',
      });
      assert.equal(denied.headers.get('x-should-retry'), 'false');
      const id = denied.headers.get('x-request-id');
      assert.ok(id && id !== first.id);
      assert.deepEqual(progress(), { active: 1, peak: 1, cancelled: 0 });
      first.cancel();
      await released();
      const next = await begin(b);
      const tokens = await next.finish();
      assert.equal(measured.length, 1);
      assert.deepEqual(tokens, measured[0]);
      await finish(
        [first.id, a, 'cancelled'],
        [id, b, 'error'],
        [next.id, b, 'ok', tokens],
      );
    },
  );
