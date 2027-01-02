import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { asMap } from './support/gateway';
import {
  creditsPath,
  order,
  topupPath,
  withCard,
} from './support/gateway-credits';

const hour = 3_600_000;
const day = 24 * hour;
async function rig(t: TestContext) {
  const f = await withCard(t);
  const buy = async (cents: number, input = order(cents)) => {
    f.checkout.id = 'cs_' + randomUUID();
    const response = await f.request(topupPath, input, f.cookie);
    const { error } = await asMap(response);
    return [response.status, (error as { code?: string } | undefined)?.code];
  };
  const age = (ms: number) =>
    f.db.raw.prepare('UPDATE user SET created_at=?').run(Date.now() - ms);
  const left = async () =>
    (await asMap(await f.request(creditsPath, undefined, f.cookie))).cardCents;
  return { f, buy, age, left };
}

void test('a new account can buy at most 20 USD by card in a day, paid or not', async (t) => {
  const { f, buy, left } = await rig(t);
  assert.equal(await left(), 2000);
  assert.deepEqual(await buy(2001), [429, 'card_limit_reached']);
  const first = order(1500);
  assert.equal((await buy(1500, first))[0], 200);
  assert.equal(await left(), 500);
  assert.deepEqual(await buy(501), [429, 'card_limit_reached']);
  assert.equal((await buy(500))[0], 200);
  assert.equal(await left(), 0);
  assert.deepEqual(await buy(100), [429, 'card_limit_reached']);
  f.db.raw.prepare('UPDATE credit_orders SET created=created-?').run(day);
  assert.deepEqual(await buy(100), [429, 'card_limit_reached']);
  f.db.raw.prepare('UPDATE credit_orders SET created=created-?').run(hour);
  assert.equal((await buy(2000))[0], 200);
});

void test('simultaneous card orders cannot exceed the limit of a new account', async (t) => {
  const { buy, left } = await rig(t);
  const results = await Promise.all(Array.from({ length: 5 }, () => buy(900)));
  assert.equal(results.filter(([status]) => status !== 429).length, 2);
  assert.equal(await left(), 200);
});

void test('the card limit ends after 30 days and never applies to USDC', async (t) => {
  const { f, buy, age, left } = await rig(t);
  Object.assign(f.env, {
    USDC_RECIPIENT: '11111111111111111111111111111112',
    SOLANA_RPC_URL: 'https://rpc.example',
  });
  assert.equal((await buy(0, { ...order(10_000), method: 'usdc' }))[0], 200);
  assert.equal(await left(), 2000);
  age(30 * day - hour);
  assert.equal((await buy(10_000))[0], 429);
  age(30 * day);
  assert.equal(await left(), null);
  assert.equal((await buy(10_000))[0], 200);
});

void test('a card checkout closes one hour after its order', async (t) => {
  const { f, buy } = await rig(t);
  const before = Math.floor(Date.now() / 1000);
  assert.equal((await buy(500))[0], 200);
  const body = new URLSearchParams(await f.sent[0]?.text());
  const expires = Number(body.get('expires_at'));
  assert.ok(expires >= before + 3600 && expires <= before + 3605);
});

void test('an order that failed at Stripe can be retried at once but not when its checkout would be too short', async (t) => {
  const { f, buy, left } = await rig(t);
  const card = order(2000);
  f.checkout.url = '';
  assert.equal((await buy(2000, card))[0], 502);
  assert.equal(await left(), 0);
  f.checkout.url = 'https://checkout.stripe.com/c/pay/synthetic';
  assert.equal((await buy(2000, card))[0], 200);
  f.db.raw
    .prepare('UPDATE credit_orders SET checkout=NULL,created=created-?')
    .run(hour / 2);
  const calls = f.sent.length;
  assert.equal((await buy(2000, card))[0], 400);
  assert.equal(f.sent.length, calls);
});
