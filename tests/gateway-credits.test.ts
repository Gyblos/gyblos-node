import assert from 'node:assert/strict';
import { test } from 'node:test';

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
  assert.equal(data.get('payment_method_types[0]'), 'card');
  assert.equal(data.get('mode'), 'payment');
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
