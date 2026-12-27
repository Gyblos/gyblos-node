import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CODES,
  parseBuyerApiKeysReply,
  parseBuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';

import {
  fetchVectorExchange,
  secretLeaks,
  startBuyerApiVectorHost,
  vectorLiveState,
  type BuyerApiVector,
  type RecordedExchange,
} from './support/buyer-api-vectors';

const readVector = async () =>
  JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/buyer-api-v2.json'),
      ),
      'utf8',
    ),
  ) as BuyerApiVector;

void test('buyer API golden vectors replay against the real loopback handler', async () => {
  const vector = await readVector();
  const { host } = await startBuyerApiVectorHost();
  const live = vectorLiveState();
  try {
    for (const exchange of vector.exchanges) {
      const { frame, body } = await fetchVectorExchange(
        host.url,
        exchange,
        live,
      );
      assert.deepEqual(secretLeaks(body), [], exchange.name);
      assert.deepEqual(frame, exchange.response, exchange.name);
    }
  } finally {
    await host.close();
  }
});

void test('buyer API vectors name every operator route the desktop calls', async () => {
  const vector = await readVector();
  const paths = new Set(
    vector.exchanges.map((exchange: RecordedExchange) => exchange.request.path),
  );
  for (const path of [
    BUYER_API.STATUS_PATH,
    BUYER_API.CHAT_PATH,
    BUYER_API.CHANNEL_CHAT_PATH,
    BUYER_API.CHANNEL_ELIGIBILITY_PATH,
    BUYER_API.CHANNEL_PREPARE_PATH,
    BUYER_API.BALANCE_PATH,
    BUYER_API.PAID_PREPARATION_PATH,
    BUYER_API.RECONCILE_POOL_PATH,
    BUYER_API.CANCEL_QUEUED_PATH,
    BUYER_API_KEYS.PATH,
  ])
    assert.ok(paths.has(path), path);
});

void test('buyer API frames parse with the shared local contracts', async () => {
  const vector = await readVector();
  const { host } = await startBuyerApiVectorHost();
  const live = vectorLiveState();
  const bodies = new Map<string, unknown>();
  try {
    for (const exchange of vector.exchanges)
      bodies.set(
        exchange.name,
        (await fetchVectorExchange(host.url, exchange, live)).body,
      );
  } finally {
    await host.close();
  }
  const snapshot = (name: string) =>
    parseBuyerApiKeysSnapshot(
      (bodies.get(name) as { snapshot: unknown }).snapshot,
    );
  assert.equal(
    parseBuyerApiPolicy(bodies.get('status')).version,
    BUYER_API.VERSION,
  );
  assert.equal(
    (bodies.get('chat-stale-policy') as { object: string }).object,
    'chat.completion',
  );
  assert.deepEqual(bodies.get('api-keys-invalid'), {
    error: { code: BUYER_KEY_CODES.INVALID },
  });
  assert.deepEqual(bodies.get('api-keys-delegated-forbidden'), {
    error: { code: BUYER_KEY_CODES.UNAUTHORIZED },
  });
  assert.equal(
    (bodies.get('api-keys-revoked-bearer') as { error: { code: string } }).error
      .code,
    PAID_BUYER_CODES.UNAUTHORIZED,
  );
  assert.deepEqual(snapshot('api-keys-snapshot').keys, []);
  const created = parseBuyerApiKeysReply(bodies.get('api-keys-create'));
  assert.equal(created.created?.id, created.snapshot.keys[0]?.id);
  assert.ok(!created.snapshot.keys[0]?.revoked);
  const revoked = snapshot('api-keys-revoke');
  assert.equal(revoked.keys[0]?.revoked, true);
  assert.equal(revoked.keys[0]?.limitAtomic, '100');
  assert.equal(revoked.keys[0]?.spentAtomic, '0');
  assert.equal(revoked.keys[0]?.name, 'Coding tools');
});
