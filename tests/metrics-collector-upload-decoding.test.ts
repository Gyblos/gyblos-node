import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COLLECTOR_ERRORS,
  COLLECTOR_HEADER_VALUES,
  COLLECTOR_HEADERS,
  COLLECTOR_ROUTES,
} from '@gyblos/metrics-collector/constants';
import { createMemoryStorage } from '@gyblos/metrics-collector/storage-memory';

import {
  COLLECTOR_CLIENT_IP,
  COLLECTOR_ORIGIN,
  responseJson,
  signUpload,
  testCollector,
} from './support/metrics-collector';
import { freePair, sellerUpload } from './support/receipt-upload';

void test('an upload body with a byte-order mark is refused as an invalid upload', async () => {
  const { post } = testCollector(createMemoryStorage().storage);
  const { seller, receipt } = await freePair();
  const body = await signUpload(
    sellerUpload(seller.nodeId, receipt),
    seller.sign,
  );
  assert.deepEqual(
    await responseJson(await post(`\uFEFF${JSON.stringify(body)}`)),
    {
      status: 400,
      body: { error: COLLECTOR_ERRORS.INVALID_UPLOAD },
    },
  );
});

void test('an upload body that is not valid UTF-8 is refused as an invalid upload', async () => {
  const { app } = testCollector(createMemoryStorage().storage);
  const response = await app.request(
    `${COLLECTOR_ORIGIN}${COLLECTOR_ROUTES.RECEIPTS}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': COLLECTOR_CLIENT_IP,
      },
      body: new Uint8Array([0x7b, 0xff, 0x7d]),
    },
  );
  assert.deepEqual(await responseJson(response), {
    status: 400,
    body: { error: COLLECTOR_ERRORS.INVALID_UPLOAD },
  });
});

void test('a rate-limited upload answers 429 with the static Retry-After hint', async () => {
  const { post } = testCollector(createMemoryStorage().storage, { ip: false });
  const response = await post({});
  assert.equal(response.status, 429);
  assert.equal(
    response.headers.get(COLLECTOR_HEADERS.RETRY_AFTER),
    COLLECTOR_HEADER_VALUES.RETRY_AFTER_SECONDS,
  );
  assert.deepEqual(await response.json(), {
    error: COLLECTOR_ERRORS.RATE_LIMITED,
  });
});
