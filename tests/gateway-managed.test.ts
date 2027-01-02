import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import { batchDeferred } from './support/batch-deferred';
import { asMap, sampleChat } from './support/gateway';
import {
  listing,
  managedGateway,
  paidInput,
  paidReply,
} from './support/gateway-managed';

void test('managed credit spending requires explicit account, key and model scope', async (t) => {
  const f = await managedGateway(t);
  const old = await f.issue();
  const enabled = await f.issue(true);
  const { creditsEnabled, keys } = await f.summary();
  assert.equal(creditsEnabled, true);
  assert.ok(Array.isArray(keys));
  assert.deepEqual(
    keys
      .filter(record)
      .map((item) => item.managed)
      .sort(),
    [0, 1],
  );
  const list = async (key: string) =>
    asMap(await f.request('/v1/models', undefined, '', key));
  const first = await list(old.secret);
  assert.ok(!JSON.stringify(first).includes('managed/'));
  const second = await list(enabled.secret);
  assert.ok(Array.isArray(second.data));
  const route = second.data
    .filter(record)
    .find((item) => item.id === 'managed/first');
  assert.ok(route);
  assert.equal(route.funding, 'credits');
  assert.equal(route.owned_by, 'managed');
  assert.equal(route.maxInputTokens, 50000);
  assert.equal(route.maxOutputTokens, 4096);
  assert.equal(route.inputMicrosPerMillion, 10_000_000);
  assert.equal(route.outputMicrosPerMillion, 20_000_000);
  assert.equal(route.maxChargeMicros, 581_920);
  assert.ok(!JSON.stringify(second).includes(f.seller.secret));
  assert.equal((await f.post(old.secret)).status, 403);
  assert.equal((await f.post(enabled.secret)).status, 402);
  assert.equal((await f.post(enabled.secret, sampleChat)).status, 200);
  assert.equal(
    (await f.post(enabled.secret, { ...paidInput, model: 'managed/missing' }))
      .status,
    404,
  );
  assert.equal(f.calls.length, 0);
  assert.equal(
    (await f.request('/api/console/chat', paidInput, f.cookie)).status,
    403,
  );
  Object.assign(f.env, { CREDITS_ENABLED: undefined });
  assert.equal((await f.post(enabled.secret)).status, 403);
  assert.equal(
    (
      await f.request(
        '/api/console/keys',
        { name: 'Disabled', limit: 3, external: false, managed: true },
        f.cookie,
      )
    ).status,
    400,
  );
});

void test('managed accounts use a pinned operator bridge and capture usage instead of the reservation', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.spend();
  const response = await f.post(key);
  assert.equal(response.status, 200);
  const id = response.headers.get('x-request-id');
  assert.ok(id);
  const reply = await asMap(response);
  assert.equal(reply.model, 'managed/first');
  assert.equal(reply.gyblos_payment, undefined);
  assert.ok(!JSON.stringify(reply).includes('cumulativeAtomic'));
  assert.deepEqual(f.calls, [
    {
      id: 'managed-' + f.seller.seller,
      body: {
        requestId: id,
        seller: f.seller.seller,
        chat: { ...paidInput, model: sampleChat.model },
        maxAtomic: '493366',
        prices: {
          inputAtomicPerMtok: '9828000',
          outputAtomicPerMtok: '19656000',
        },
      },
    },
  ]);
  const state = await f.balance();
  assert.equal(state.availableMicros, 4_999_800);
  assert.equal(state.heldMicros, 0);
  assert.deepEqual(
    (await f.entries()).map((row) => [row.kind, row.amountMicros]),
    [
      ['capture', 200],
      ['hold', 502000],
      ['topup', 5_000_000],
    ],
  );
  const summary = await f.summary();
  assert.ok(Array.isArray(summary.recent));
  const latest = summary.recent.filter(record)[0];
  assert.equal(latest?.id, id);
  assert.equal(latest?.costMicros, 200);
  assert.equal(latest?.heldMicros, 0);
  for (const value of [
    key,
    'request-canary',
    'response-canary',
    f.seller.secret,
  ])
    assert.ok(!f.db.dump().includes(value));
});

void test('identical usage on two managed routes follows the tariff and reservation of each seller', async (t) => {
  const secondary = listing('second', 'b'.repeat(64));
  const f = await managedGateway(t, async (account) => {
    const result = paidReply();
    if (account.id === 'managed-' + secondary.seller) {
      const approval = result.gyblos_payment;
      approval.maxAtomic = '986732';
      approval.expectedAtomic = '394';
      approval.session.approvedAtomic = '394';
      approval.session.cumulativeAtomic = '394';
    }
    return Response.json(result);
  });
  const model = secondary.models[0]!;
  model.inputAtomicPerMtok = '18900000';
  model.outputAtomicPerMtok = '37800000';
  f.configure([f.seller, secondary]);
  await f.fund();
  const key = await f.spend();
  const replies = await Promise.all([
    f.post(key),
    f.post(key, { ...paidInput, model: 'managed/second' }),
  ]);
  const entries = await f.entries();
  for (const [i, response] of replies.entries()) {
    assert.equal(response.status, 200);
    const id = response.headers.get('x-request-id');
    assert.ok(id);
    assert.deepEqual(
      entries
        .filter((row) => row.ref === id)
        .map((row) => [row.kind, row.amountMicros]),
      [
        ['capture', i === 0 ? 200 : 400],
        ['hold', i === 0 ? 502000 : 1004000],
      ],
    );
  }
  const balance = await f.balance();
  assert.equal(balance.availableMicros, 4999400);
  assert.equal(balance.heldMicros, 0);
});

void test('two keys competing for the same budget cannot spend the same credits', async (t) => {
  let done: () => void = () => {};
  const hold = new Promise<void>((resolve) => {
    done = resolve;
  });
  const f = await managedGateway(t, async () => {
    await hold;
    return Response.json(paidReply());
  });
  await f.fund(100);
  const keys = await Promise.all([f.spend(), f.spend()]);
  const calls = keys.map((key, index) =>
    f.post(key, {
      ...paidInput,
      model: index ? 'managed/first' : 'managed/second',
    }),
  );
  const first = await Promise.race(calls);
  try {
    assert.equal(first.status, 402);
    assert.equal((await f.balance()).availableMicros, 498000);
    assert.equal((await f.balance()).heldMicros, 502000);
  } finally {
    done();
  }
  const result = await Promise.all(calls);
  assert.deepEqual(result.map((res) => res.status).sort(), [200, 402]);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.balance()).availableMicros, 999800);
  assert.equal((await f.balance()).heldMicros, 0);
});

void test('a managed replay returns the first request reference and never spends twice', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const key = await f.spend();
  const send = () => f.post(key, paidInput, { 'idempotency-key': 'order-1' });
  const results = await Promise.all([send(), send()]);
  assert.deepEqual(results.map((res) => res.status).sort(), [200, 409]);
  assert.equal(
    results[0]?.headers.get('x-request-id'),
    results[1]?.headers.get('x-request-id'),
  );
  assert.equal((await send()).status, 409);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.balance()).availableMicros, 4_999_800);
  const { recent, keys } = await f.summary();
  assert.ok(Array.isArray(recent) && Array.isArray(keys));
  assert.equal(recent.length, 1);
  assert.equal(keys.filter(record)[0]?.used, 1);
});

void test('a managed replay keeps the original request ID even at the daily limit', async (t) => {
  const f = await managedGateway(t);
  await f.fund();
  const { secret } = await f.issue(true, f.cookie, 1);
  const send = (token: string) =>
    f.post(secret, paidInput, { 'idempotency-key': token });
  const first = await send('only-request');
  assert.equal(first.status, 200);
  const id = first.headers.get('x-request-id');
  assert.ok(id);
  const replay = await send('only-request');
  assert.equal(replay.status, 409);
  assert.equal(replay.headers.get('x-request-id'), id);
  assert.equal((await send('new-request')).status, 429);
  assert.equal(f.calls.length, 1);
  const { recent, keys } = await f.summary();
  assert.ok(Array.isArray(recent) && Array.isArray(keys));
  assert.equal(recent.length, 1);
  assert.equal(keys.filter(record)[0]?.used, 1);
});

void test(
  'an in-flight replay keeps its seller while the next operation takes spare capacity',
  { timeout: 10000 },
  async (t) => {
    const ready = batchDeferred<void>();
    const both = batchDeferred<void>();
    let active = 0;
    const f = await managedGateway(t, async () => {
      active += 1;
      if (active === 2) both.resolve();
      await ready.promise;
      return Response.json(paidReply());
    });
    f.configure([f.seller, listing('first', f.other.seller)]);
    await f.fund();
    const key = await f.spend();
    const send = (token: string) =>
      f.post(key, paidInput, {
        'idempotency-key': token,
        'x-gyblos-session': 'synthetic-thread',
      });
    const first = send('first');
    const second = send('second');
    let replay: Response;
    try {
      await both.promise;
      replay = await send('first');
      assert.equal(replay.status, 409);
      assert.equal((await send('third')).status, 429);
      assert.equal(new Set(f.calls.map(({ id }) => id)).size, 2);
      assert.equal(f.calls.length, 2);
      assert.equal((await f.balance()).heldMicros, 1_004_000);
    } finally {
      ready.resolve();
    }
    const results = await Promise.all([first, second]);
    assert.deepEqual(
      results.map((reply) => reply.status),
      [200, 200],
    );
    assert.equal(
      replay.headers.get('x-request-id'),
      results[0].headers.get('x-request-id'),
    );
    assert.equal((await f.balance()).heldMicros, 0);
    assert.equal((await f.balance()).availableMicros, 4_999_600);
  },
);

void test('only proven unsent work releases funds while ambiguous work blocks just its seller', async (t) => {
  let refused = true;
  const f = await managedGateway(t, async (account) => {
    if (account.id.endsWith('b')) return Response.json(paidReply());
    if (refused)
      return Response.json(
        { error: { gyblos_never_sent: true } },
        { status: 429 },
      );
    return Response.json({
      choices: [],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  });
  await f.fund();
  const key = await f.spend();
  assert.equal((await f.post(key)).status, 429);
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal((await f.entries())[0]?.kind, 'release');
  refused = false;
  assert.equal((await f.post(key)).status, 502);
  assert.equal((await f.balance()).heldMicros, 502000);
  assert.equal((await f.post(key)).status, 503);
  assert.equal(f.calls.length, 2);
  assert.equal(
    (await f.post(key, { ...paidInput, model: 'managed/second' })).status,
    200,
  );
  assert.equal((await f.balance()).heldMicros, 502000);
  assert.equal((await f.balance()).availableMicros, 4_497_800);
});

void test('a managed call defaults to the offer limit while an explicit oversized output is rejected', async (t) => {
  const f = await managedGateway(t, async () =>
    Response.json({ error: { gyblos_never_sent: true } }, { status: 429 }),
  );
  const item = f.seller.models[0];
  assert.ok(item);
  item.maxOutputTokens = 64;
  f.configure([f.seller]);
  await f.fund();
  const key = await f.spend();
  assert.equal((await f.post(key)).status, 400);
  const smaller = await f.post(key, { ...sampleChat, model: 'managed/first' });
  assert.equal(smaller.status, 429);
  const body = f.calls[0]?.body;
  assert.ok(record(body) && record(body.chat));
  assert.equal(body.chat.max_tokens, 64);
});
