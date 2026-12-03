import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPaypalSandbox } from '@gyblos/payments-paypal';

void test('a caller cannot increase the adapter capture ceiling by supplying an extra argument', async () => {
  let captures = 0;
  const payment = createPaypalSandbox({
    clientId: 'test-id',
    clientSecret: 'test-secret',
    returnOrigin: 'http://127.0.0.1:8765',
    fetch: async (input) => {
      if (String(input).endsWith('/v1/oauth2/token'))
        return Response.json({ access_token: 'synthetic-token' });
      captures += 1;
      return Response.json({
        id: 'CAPTURE1',
        status: 'COMPLETED',
        amount: { currency_code: 'USD', value: '2.00' },
      });
    },
  });
  await assert.rejects(
    Reflect.apply(payment.capture, undefined, ['AUTH1', 200, 1000]),
  );
  assert.equal(captures, 0);
});

void test('sandbox sends and verifies exactly the chosen order and authorization amount', async () => {
  for (const limit of [100, 500, 1000]) {
    const price = (limit / 100).toFixed(2);
    let sentAmount: unknown;
    let captureBody: unknown;
    let authorized = false;
    const payment = createPaypalSandbox({
      clientId: 'test-id',
      clientSecret: 'test-secret',
      returnOrigin: 'http://127.0.0.1:8765',
      fetch: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/oauth2/token'))
          return Response.json({ access_token: 'synthetic-token' });
        if (url.endsWith('/v2/checkout/orders')) {
          const body: unknown = JSON.parse(String(init?.body));
          sentAmount = body;
          return Response.json(
            {
              id: 'ORDER1',
              status: 'CREATED',
              links: [
                {
                  rel: 'approve',
                  href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER1',
                },
              ],
            },
            { status: 201 },
          );
        }
        if (url.endsWith('/v2/checkout/orders/ORDER1') && authorized)
          return Response.json({
            id: 'ORDER1',
            status: 'COMPLETED',
            intent: 'AUTHORIZE',
            purchase_units: [
              {
                custom_id: 'REQUEST1',
                amount: { currency_code: 'USD', value: price },
                payments: {
                  authorizations: [
                    {
                      id: 'AUTH1',
                      status: 'CREATED',
                      amount: { currency_code: 'USD', value: price },
                    },
                  ],
                },
              },
            ],
          });
        if (url.endsWith('/v2/checkout/orders/ORDER1'))
          return Response.json({
            id: 'ORDER1',
            status: 'APPROVED',
            intent: 'AUTHORIZE',
            purchase_units: [
              {
                custom_id: 'REQUEST1',
                amount: { currency_code: 'USD', value: price },
              },
            ],
          });
        if (url.endsWith('/authorize')) {
          authorized = true;
          return Response.json({
            id: 'ORDER1',
            status: 'COMPLETED',
            purchase_units: [
              {
                amount: { currency_code: 'USD', value: price },
                payments: {
                  authorizations: [
                    {
                      id: 'AUTH1',
                      status: 'CREATED',
                      amount: { currency_code: 'USD', value: price },
                    },
                  ],
                },
              },
            ],
          });
        }
        if (url.endsWith('/v2/payments/authorizations/AUTH1'))
          return Response.json({
            id: 'AUTH1',
            status: 'CREATED',
            amount: { currency_code: 'USD', value: price },
          });
        if (url.endsWith('/capture')) {
          captureBody = JSON.parse(String(init?.body));
          const charge = limit === 100 ? '0.10' : '1.10';
          return Response.json({
            id: 'CAPTURE1',
            status: 'COMPLETED',
            amount: { currency_code: 'USD', value: charge },
          });
        }
        throw new Error('unexpected synthetic request');
      },
    });
    await payment.create('REQUEST1', undefined, limit);
    assert.match(
      JSON.stringify(sentAmount),
      new RegExp(`"value":"${price.replace('.', '\\.')}"`),
    );
    const differentLimit = limit === 100 ? 500 : 100;
    await assert.rejects(
      payment.isApproved('ORDER1', 'REQUEST1', differentLimit),
    );
    assert.equal(await payment.isApproved('ORDER1', 'REQUEST1', limit), true);
    await assert.rejects(
      payment.authorize('ORDER1', 'REQUEST1', differentLimit),
    );
    assert.equal(await payment.isApproved('ORDER1', 'REQUEST1', limit), true);
    assert.equal(
      (await payment.authorize('ORDER1', 'REQUEST1', limit)).authorizationId,
      'AUTH1',
    );
    const lease = await payment.beginReview(
      'ORDER1',
      'REQUEST1',
      'AUTH1',
      limit,
    );
    await assert.rejects(lease.capture(limit + 1));
    const charge = limit === 100 ? 10 : 110;
    assert.equal((await lease.capture(charge)).captureId, 'CAPTURE1');
    assert.match(
      JSON.stringify(captureBody),
      new RegExp(`"value":"${(charge / 100).toFixed(2).replace('.', '\\.')}"`),
    );
    lease.release();
  }
});
