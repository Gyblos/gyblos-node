import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPaypalSandbox } from '@gyblos/payments-paypal';
import { PAYPAL_ERROR_CODES } from '@gyblos/protocol/constants';
import { PaypalError } from '@gyblos/protocol/paypal-payment';

void test('authorization consumes a matching approved-order token exactly once', async () => {
  let tokens = 0;
  let authorizations = 0;
  const payment = createPaypalSandbox({
    clientId: 'test-id',
    clientSecret: 'test-secret',
    returnOrigin: 'http://127.0.0.1:8765',
    fetch: async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) {
        tokens += 1;
        return Response.json({ access_token: 'synthetic-token' });
      }
      if (url.endsWith('/v2/checkout/orders/ORDER1'))
        return Response.json({
          id: 'ORDER1',
          status: 'APPROVED',
          intent: 'AUTHORIZE',
          purchase_units: [
            {
              custom_id: 'REQUEST1',
              amount: { currency_code: 'USD', value: '1.00' },
            },
          ],
        });
      authorizations += 1;
      return Response.json({
        id: 'ORDER1',
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              authorizations: [
                {
                  id: 'AUTH1',
                  status: 'CREATED',
                  amount: { currency_code: 'USD', value: '1.00' },
                },
              ],
            },
          },
        ],
      });
    },
  });
  await assert.rejects(payment.authorize('ORDER1', 'REQUEST1'));
  assert.equal(authorizations, 0);
  assert.equal(await payment.isApproved('ORDER1', 'REQUEST1'), true);
  await assert.rejects(payment.authorize('ORDER2', 'REQUEST1'));
  assert.equal(authorizations, 0);
  assert.equal(await payment.isApproved('ORDER1', 'REQUEST1'), true);
  await payment.authorize('ORDER1', 'REQUEST1');
  assert.equal(authorizations, 1);
  await assert.rejects(payment.authorize('ORDER1', 'REQUEST1'));
  assert.equal(authorizations, 1);
  assert.equal(tokens, 2);
});

void test('concurrent authorization attempts cannot consume the same approval twice', async () => {
  let release: (() => void) | undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const payment = createPaypalSandbox({
    clientId: 'test-id',
    clientSecret: 'test-secret',
    returnOrigin: 'http://127.0.0.1:8765',
    fetch: async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token'))
        return Response.json({ access_token: 'synthetic-token' });
      if (url.endsWith('/v2/checkout/orders/ORDER1'))
        return Response.json({
          id: 'ORDER1',
          status: 'APPROVED',
          intent: 'AUTHORIZE',
          purchase_units: [
            {
              custom_id: 'REQUEST1',
              amount: { currency_code: 'USD', value: '1.00' },
            },
          ],
        });
      calls += 1;
      await wait;
      return Response.json({
        id: 'ORDER1',
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              authorizations: [
                {
                  id: 'AUTH1',
                  status: 'CREATED',
                  amount: { currency_code: 'USD', value: '1.00' },
                },
              ],
            },
          },
        ],
      });
    },
  });
  assert.equal(await payment.isApproved('ORDER1', 'REQUEST1'), true);
  const first = payment.authorize('ORDER1', 'REQUEST1');
  try {
    await assert.rejects(payment.isApproved('ORDER1', 'REQUEST1'));
    await assert.rejects(payment.authorize('ORDER1', 'REQUEST1'));
    assert.equal(calls, 1);
  } finally {
    assert.ok(release);
    release();
    await first;
  }
});

void test('authorization requires a valid request reference before any network call', async () => {
  let calls = 0;
  const payment = createPaypalSandbox({
    clientId: 'test-id',
    clientSecret: 'test-secret',
    returnOrigin: 'http://127.0.0.1:8765',
    fetch: async () => {
      calls += 1;
      throw new Error('unexpected network call');
    },
  });
  for (const args of [['ORDER1'], ['ORDER1', 'bad value']]) {
    const result: unknown = Reflect.apply(payment.authorize, payment, args);
    assert.ok(result instanceof Promise);
    await assert.rejects(result, (error: unknown) => {
      assert.ok(error instanceof PaypalError);
      assert.equal(error.code, PAYPAL_ERROR_CODES.INVALID_RESPONSE);
      return true;
    });
  }
  assert.equal(calls, 0);
});
