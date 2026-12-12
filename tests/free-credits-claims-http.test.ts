import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';

import {
  buyer,
  CLIENT_IP,
  fixture,
  limiter,
  ORIGIN,
} from './support/free-credits-fixture';

void test('an exhausted IP limit refuses a body of the wrong type before it is parsed', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.app.request(`${ORIGIN}/v1/claims/start`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'cf-connecting-ip': CLIENT_IP },
    body: '{}',
  });
  assert.equal(reply.status, 429);
  const body: Record<string, unknown> = JSON.parse(await reply.text());
  assert.equal(body.error, CREDIT_CODES.RATE_LIMITED);
});

void test('an exhausted IP limit refuses an invalid body before its fields are checked', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.post('/v1/claims/start', {
    buyer: 'not-an-address',
  });
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, CREDIT_CODES.RATE_LIMITED);
});

void test('the IP limiter refuses before GitHub is called', async () => {
  const credit = fixture({ ipLimiter: limiter(false) });
  const reply = await credit.post('/v1/claims/start', {
    buyer: buyer.address,
  });
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, CREDIT_CODES.RATE_LIMITED);
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a missing limiter binding fails closed', async () => {
  const credit = fixture({ ipLimiter: null });
  const reply = await credit.post('/v1/claims/start', {
    buyer: buyer.address,
  });
  assert.equal(reply.status, 503);
  assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  assert.equal(credit.github.state.calls.length, 0);
});

void test('a missing configuration or database makes every route unavailable', async () => {
  for (const credit of [
    fixture({ config: null }),
    fixture({ database: false }),
  ]) {
    const reply = await credit.post('/v1/claims/start', {
      buyer: buyer.address,
    });
    assert.equal(reply.status, 503);
    assert.equal(reply.body.error, CREDIT_CODES.UNAVAILABLE);
  }
});

void test('plain http requests and non-JSON bodies are refused', async () => {
  const credit = fixture();
  const insecure = await credit.post(
    '/v1/claims/start',
    { buyer: buyer.address },
    { origin: 'http://credits.gyblos.com' },
  );
  assert.equal(insecure.status, 400);
  assert.equal(insecure.body.error, CREDIT_CODES.HTTPS_REQUIRED);
  const wrongType = await credit.app.request(
    'https://credits.gyblos.com/v1/claims/complete',
    {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'cf-connecting-ip': CLIENT_IP },
      body: '{}',
    },
  );
  assert.equal(wrongType.status, 415);
});

void test('bodies over the limit are refused before parsing', async () => {
  const credit = fixture();
  const reply = await credit.post('/v1/claims/complete', {
    claimToken: 'x'.repeat(5000),
  });
  assert.equal(reply.status, 413);
  assert.equal(reply.body.error, CREDIT_CODES.BODY_TOO_LARGE);
});

void test('a body stream without a declared length is cut off once it passes the limit', async () => {
  const credit = fixture();
  let pulled = 0;
  const chunk = new TextEncoder().encode(' '.repeat(1024));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled > 10_000) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': CLIENT_IP,
    },
    body: stream,
    duplex: 'half',
  };
  const response = await credit.app.fetch(
    new Request(`${ORIGIN}/v1/claims/complete`, init),
  );
  assert.equal(response.status, 413);
  assert.ok(pulled <= 6, `the body was read ${pulled} chunks deep`);
});

void test('an unknown route answers with the JSON error envelope', async () => {
  const credit = fixture();
  const response = await credit.app.request(`${ORIGIN}/v1/unknown`);
  assert.equal(response.status, 404);
  const body: Record<string, unknown> = JSON.parse(await response.text());
  assert.equal(body.error, CREDIT_CODES.NOT_FOUND);
});

void test('a complete body with a buyer or missing fields is refused as an invalid request', async () => {
  const credit = fixture();
  const extra = await credit.post('/v1/claims/complete', {
    claimToken: 'x',
    buyer: buyer.address,
  });
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, CREDIT_CODES.INVALID_REQUEST);
  const missing = await credit.post('/v1/claims/complete', {});
  assert.equal(missing.status, 400);
});
