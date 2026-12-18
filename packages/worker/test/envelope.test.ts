import assert from 'node:assert/strict';
import test from 'node:test';

import { Hono } from 'hono';

import { errorResponse } from '@gyblos/worker/envelope';

void test('the error envelope carries only the static code and the header when one is given', async () => {
  const app = new Hono();
  app.get('/limited', (context) =>
    errorResponse(context, 'RATE_LIMITED', 429, {
      name: 'retry-after',
      value: '60',
    }),
  );
  app.get('/plain', (context) => errorResponse(context, 'INVALID_RECORD', 400));
  const limited = await app.request('/limited');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.deepEqual(await limited.json(), { error: 'RATE_LIMITED' });
  const plain = await app.request('/plain');
  assert.equal(plain.status, 400);
  assert.equal(plain.headers.get('retry-after'), null);
  assert.deepEqual(await plain.json(), { error: 'INVALID_RECORD' });
});
