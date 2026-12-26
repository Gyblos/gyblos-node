import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';

import type { GatewayPorts } from '@gyblos/gateway/edge';

import { asMap, setupConsole } from './gateway';

export const creditsPath = '/api/console/credits';
export const topupPath = '/api/console/topups';
export const checkPath = topupPath + '/check';
export function order(cents = 500) {
  return { id: randomUUID(), method: 'card', cents, confirm: true };
}

export async function withCard(
  t: TestContext,
  custom: Partial<GatewayPorts> = {},
) {
  const secret = randomBytes(32).toString('hex');
  const hook = randomBytes(32).toString('hex');
  const checkout = {
    id: 'cs_' + randomUUID(),
    object: 'checkout.session',
    mode: 'payment',
    livemode: true,
    payment_status: 'unpaid',
    status: 'open',
    currency: 'usd',
    payment_intent: 'pi_' + randomUUID(),
    amount_total: 0,
    client_reference_id: '',
    payment_method_types: ['card'],
    url: 'https://checkout.stripe.com/c/pay/synthetic',
  };
  const sent: Request[] = [];
  const f = await setupConsole({
    upstream: async (req) => {
      sent.push(req.clone());
      assert.equal(req.headers.get('authorization'), 'Bearer ' + secret);
      if (req.method === 'POST') {
        assert.equal(req.url, 'https://api.stripe.com/v1/checkout/sessions');
        const data = new URLSearchParams(await req.text());
        checkout.amount_total = Number(
          data.get('line_items[0][price_data][unit_amount]'),
        );
        checkout.client_reference_id = data.get('client_reference_id') ?? '';
      } else
        assert.equal(
          req.url,
          'https://api.stripe.com/v1/checkout/sessions/' + checkout.id,
        );
      return Response.json(checkout);
    },
    ...custom,
  });
  t.after(() => f.db.raw.close());
  Object.assign(f.env, {
    CREDITS_ENABLED: '1',
    STRIPE_SECRET_KEY: secret,
    STRIPE_WEBHOOK_SECRET: hook,
  });
  const cookie = await f.session();
  const balance = async (session = cookie) =>
    asMap(await f.request(creditsPath, undefined, session));
  function markPaid() {
    checkout.payment_status = 'paid';
    checkout.status = 'complete';
  }
  const webhook = (
    type = 'checkout.session.completed',
    payload: unknown = checkout,
    valid = true,
  ) => {
    const body = JSON.stringify({
      id: 'evt_' + randomUUID(),
      type,
      livemode: true,
      object: 'event',
      data: { object: payload },
    });
    const now = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', valid ? hook : secret)
      .update(now + '.' + body)
      .digest('hex');
    return f.app.request(
      f.env.ORIGIN + '/webhooks/stripe',
      {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/json',
          'stripe-signature': 't=' + now + ',v1=' + signature,
        },
      },
      f.env,
    );
  };
  const fund = async (cents = 500) => {
    const input = order(cents);
    assert.equal((await f.request(topupPath, input, cookie)).status, 200);
    markPaid();
    assert.equal((await webhook()).status, 200);
    assert.equal((await balance()).availableMicros, cents * 10_000);
    return input;
  };
  return { ...f, cookie, checkout, sent, markPaid, webhook, balance, fund };
}
