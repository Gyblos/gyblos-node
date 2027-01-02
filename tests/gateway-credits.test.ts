import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '@gyblos/gateway/worker';

import { asMap, setupConsole } from './support/gateway';
import {
  checkPath,
  creditsPath,
  order,
  topupPath,
  withCard,
} from './support/gateway-credits';

void test('credits are opt-in and require a matching console workspace', async (t) => {
  const f = await setupConsole();
  t.after(() => f.db.raw.close());
  const cookie = await f.session();
  assert.equal((await f.request(topupPath, order(), cookie)).status, 404);
  assert.equal((await f.request(creditsPath, undefined, cookie)).status, 404);
  Object.assign(f.env, { CREDITS_ENABLED: '1' });
  assert.equal((await f.request(creditsPath)).status, 401);
  assert.equal(
    (await f.request(topupPath, order(), cookie, '', f.env.ORIGIN, '8')).status,
    401,
  );
  const initial = await asMap(await f.request(creditsPath, undefined, cookie));
  assert.deepEqual(initial.methods, []);
  assert.equal(initial.availableMicros, 0);
  assert.equal(initial.heldMicros, 0);
  assert.equal((await f.request(topupPath, order(), cookie)).status, 400);
});

void test('Stripe credentials alone never enable Checkout or accept a signed webhook', async (t) => {
  const f = await withCard(t);
  for (const value of [undefined, '0', 'true', ' 1']) {
    Object.assign(f.env, { STRIPE_ENABLED: value });
    assert.deepEqual((await f.balance()).methods, []);
    assert.equal((await f.request(topupPath, order(), f.cookie)).status, 400);
    assert.equal((await f.webhook()).status, 404);
  }
  assert.equal(f.sent.length, 0);
  assert.deepEqual((await f.balance()).orders, []);
  Object.assign(f.env, { STRIPE_ENABLED: '1', CREDITS_ENABLED: '0' });
  assert.equal((await f.request(topupPath, order(), f.cookie)).status, 404);
  assert.equal((await f.webhook()).status, 404);
  assert.equal(f.sent.length, 0);
});

void test('disabling Stripe pauses manual checks, webhooks and recovery on existing orders', async (t) => {
  const f = await withCard(t);
  const card = order();
  assert.equal((await f.request(topupPath, card, f.cookie)).status, 200);
  f.markPaid();
  Object.assign(f.env, { STRIPE_ENABLED: '0' });
  const check = () => f.request(checkPath, { id: card.id }, f.cookie);
  assert.equal((await check()).status, 503);
  assert.equal((await f.webhook()).status, 404);
  const remote = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(f.checkout),
  );
  await worker.scheduled(
    {},
    {
      ...f.env,
      HOSTS: { getByName: () => assert.fail('buyer') },
      ASSETS: { fetch: () => assert.fail('asset') },
      LOGIN_LIMITER: { limit: () => assert.fail('rate') },
    },
  );
  assert.equal(remote.mock.callCount(), 0);
  assert.equal(f.sent.length, 1);
  assert.equal((await f.balance()).availableMicros, 0);
  Object.assign(f.env, { STRIPE_ENABLED: '1' });
  assert.equal((await check()).status, 200);
  assert.equal((await f.webhook()).status, 200);
  assert.equal((await f.balance()).availableMicros, 5_000_000);
});

void test('pausing top-ups refuses new orders while paid ones are credited and the balance stays visible', async (t) => {
  const f = await withCard(t);
  const card = order();
  assert.equal((await f.request(topupPath, card, f.cookie)).status, 200);
  for (const value of [undefined, '0', 'true']) {
    Object.assign(f.env, { TOPUPS_ENABLED: value });
    const paused = await f.balance();
    assert.deepEqual(paused.methods, []);
    assert.deepEqual(paused.checks, ['card']);
    assert.equal((await f.request(topupPath, order(), f.cookie)).status, 400);
    assert.equal((await f.request(topupPath, card, f.cookie)).status, 400);
  }
  assert.equal(f.sent.length, 1);
  f.markPaid();
  assert.equal((await f.webhook()).status, 200);
  const check = await f.request(checkPath, { id: card.id }, f.cookie);
  assert.equal((await asMap(check)).credited, true);
  const account = await f.balance();
  assert.equal(account.availableMicros, 5_000_000);
  assert.ok(Array.isArray(account.orders));
  assert.equal(account.orders.length, 1);
});

void test('a confirmed card order fixes the amount and the return destination before checkout', async (t) => {
  const f = await withCard(t);
  const card = order();
  for (const bad of [
    { confirm: false },
    { cents: 99 },
    { cents: 10001 },
    { cents: 110.1 },
    { cents: '500' },
    { id: 'invalid' },
    { method: 'transfer' },
    { url: 'https://elsewhere.example' },
    { owner: '8' },
    { cents: -500 },
    { method: 'usdc' },
  ])
    assert.equal(
      (await f.request(topupPath, { ...card, ...bad }, f.cookie)).status,
      400,
    );
  assert.equal(f.sent.length, 0);
  const made = await f.request(topupPath, card, f.cookie);
  assert.equal(made.status, 200);
  const created = await asMap(made);
  assert.equal(created.id, card.id);
  assert.equal(created.checkoutUrl, f.checkout.url);
  assert.equal(f.sent.length, 1);
  const req = f.sent[0];
  assert.ok(req);
  assert.ok(req.headers.get('idempotency-key')?.includes(card.id));
  const data = new URLSearchParams(await req.text());
  assert.equal(data.get('client_reference_id'), card.id);
  assert.equal(data.get('allowed_payment_method_types[0]'), 'card');
  assert.equal(data.get('mode'), 'payment');
  assert.equal(data.get('adaptive_pricing[enabled]'), 'false');
  assert.equal(data.get('line_items[0][price_data][currency]'), 'usd');
  assert.equal(data.get('line_items[0][price_data][unit_amount]'), '500');
  for (const field of ['success_url', 'cancel_url'])
    assert.equal(new URL(data.get(field) ?? '').origin, f.env.ORIGIN);
  assert.equal(
    (await f.request(topupPath, { ...card, cents: 900 }, f.cookie)).status,
    400,
  );
  assert.equal((await f.request(topupPath, card, f.cookie)).status, 200);
  assert.equal(f.sent.filter((x) => x.method === 'POST').length, 1);
  assert.equal((await f.balance()).availableMicros, 0);
  assert.equal(
    (await asMap(await f.request(checkPath, { id: card.id }, f.cookie)))
      .credited,
    false,
  );
});

void test('Stripe delivery, retries and manual checks credit a single account exactly once', async (t) => {
  const f = await withCard(t);
  const second = await f.session('guest');
  const card = order(1234);
  assert.equal((await f.request(topupPath, card, f.cookie)).status, 200);
  f.markPaid();
  const check = (session: string) =>
    f.request(checkPath, { id: card.id }, session);
  assert.equal((await check(second)).status, 404);
  assert.equal((await f.webhook(undefined, undefined, false)).status, 400);
  assert.equal((await f.balance()).availableMicros, 0);
  const replies = await Promise.all([
    f.webhook(),
    check(f.cookie),
    f.webhook(),
  ]);
  assert.ok(replies.every((x) => x.status === 200));
  assert.equal((await asMap(await check(f.cookie))).credited, true);
  const state = await f.balance();
  assert.deepEqual(state.methods, ['card']);
  assert.equal(state.availableMicros, 12_340_000);
  assert.equal(state.heldMicros, 0);
  assert.ok(Array.isArray(state.entries));
  assert.equal(state.entries.length, 1);
  assert.ok(!JSON.stringify(state).includes(f.checkout.payment_intent));
  assert.equal((await f.balance(second)).availableMicros, 0);
  assert.deepEqual((await f.balance(second)).orders, []);
});

void test('a mismatched, unpaid or test checkout never grants spendable credits', async (t) => {
  const f = await withCard(t);
  const card = order();
  assert.equal((await f.request(topupPath, card, f.cookie)).status, 200);
  f.markPaid();
  for (const mismatch of [
    { id: 'cs_other' },
    { mode: 'subscription' },
    { payment_status: 'unpaid' },
    { client_reference_id: crypto.randomUUID() },
    { currency: 'eur' },
    { amount_total: 501 },
    { livemode: false },
    { payment_intent: null },
    { status: 'expired' },
    { payment_method_types: ['link'] },
  ]) {
    const original = { ...f.checkout };
    Object.assign(f.checkout, mismatch);
    await f.webhook();
    await f.request(checkPath, { id: card.id }, f.cookie);
    assert.equal((await f.balance()).availableMicros, 0);
    Object.assign(f.checkout, original);
  }
  assert.equal((await f.webhook()).status, 200);
  assert.equal((await f.balance()).availableMicros, 5_000_000);
});

void test('a card dispute or refund freezes the affected account even if the event arrives first', async (t) => {
  for (const type of ['charge.refunded', 'charge.dispute.created']) {
    const f = await withCard(t);
    const card = order();
    assert.equal((await f.request(topupPath, card, f.cookie)).status, 200);
    const event = { id: 'ch_fake', payment_intent: f.checkout.payment_intent };
    if (type === 'charge.refunded') {
      f.markPaid();
      await f.webhook();
    }
    assert.equal((await f.webhook(type, event)).status, 200);
    f.markPaid();
    assert.equal((await f.webhook()).status, 200);
    assert.equal((await f.webhook(type, event)).status, 200);
    assert.equal((await f.balance()).frozen, true);
    assert.equal((await f.request(topupPath, order(), f.cookie)).status, 403);
    assert.equal((await f.balance(await f.session('guest'))).frozen, false);
  }
});

void test('the Worker recovers missed checkout notifications and checks only uncredited orders', async (t) => {
  const f = await withCard(t);
  const input = order();
  assert.equal((await f.request(topupPath, input, f.cookie)).status, 200);
  f.markPaid();
  const check = t.mock.method(globalThis, 'fetch', async (req: Request) => {
    assert.equal(
      req.url,
      'https://api.stripe.com/v1/checkout/sessions/' + f.checkout.id,
    );
    return Response.json(f.checkout);
  });
  const bindings = {
    ...f.env,
    HOSTS: { getByName: () => assert.fail('buyer') },
    ASSETS: { fetch: () => assert.fail('asset') },
    LOGIN_LIMITER: { limit: () => assert.fail('rate') },
  };
  await worker.scheduled({}, bindings);
  assert.equal((await f.balance()).availableMicros, 5_000_000);
  await worker.scheduled({}, bindings);
  assert.equal(check.mock.callCount(), 1);
});

void test('the Worker limits payment checks separately from sign-in and never routes webhooks to assets', async (t) => {
  const f = await withCard(t);
  const keys: string[] = [];
  const bindings = {
    ...f.env,
    HOSTS: { getByName: () => assert.fail('buyer') },
    ASSETS: { fetch: async () => Response.json({ asset: true }) },
    LOGIN_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: false };
      },
    },
  };
  const invoke = (path: string, method: string) =>
    worker.fetch(new Request(bindings.ORIGIN + path, { method }), bindings);
  assert.equal((await invoke(checkPath, 'POST')).status, 429);
  assert.equal((await invoke(topupPath, 'POST')).status, 429);
  assert.equal((await invoke('/api/console/device', 'POST')).status, 429);
  assert.equal(keys.length, 3);
  assert.notEqual(keys[0], keys[2]);
  assert.equal((await invoke('/webhooks/stripe', 'GET')).status, 404);
});
