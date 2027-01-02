import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { sellerLimits } from '@gyblos/node/node-config-limits';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import type { SellerEndpoint } from '@gyblos/protocol/peer';

import { batchDeferred } from './support/batch-deferred';

function listener(
  ended: 'error' | 'end' | 'active',
  onClose?: () => Promise<void>,
) {
  let closes = 0;
  const pending = batchDeferred<null>();
  const endpoint: SellerEndpoint = {
    id: () => 'synthetic',
    addr: () => assert.fail('No public address'),
    boundSockets: () => [],
    async acceptNext() {
      if (ended === 'error') throw Error('synthetic accept failure');
      return ended === 'end' ? null : pending.promise;
    },
    async close() {
      closes++;
      pending.resolve(null);
      await onClose?.();
    },
  };
  return { endpoint, closes: () => closes };
}

function serve(first: SellerEndpoint, second: SellerEndpoint) {
  const retired: SellerEndpoint[] = [];
  const bridge = serveSellerTransport(
    [first, second],
    { free: undefined },
    {
      relayOnly: false,
      limits: sellerLimits({}),
      onListenerEnd: (endpoint) => retired.push(endpoint),
    },
  );
  return { bridge, retired };
}

for (const reason of ['error', 'end'] as const) {
  void test(
    'a retired listener closes exactly once while its sibling stays up after ' +
      reason,
    async () => {
      const first = listener(reason);
      const second = listener('active');
      const { bridge, retired } = serve(first.endpoint, second.endpoint);
      try {
        await setImmediate();
        assert.deepEqual(retired, [first.endpoint]);
        assert.equal(first.closes(), 1);
        assert.equal(second.closes(), 0);
      } finally {
        await bridge.close();
      }
      await bridge.close();
      assert.deepEqual(retired, [first.endpoint]);
      assert.deepEqual([first.closes(), second.closes()], [1, 1]);
    },
  );
}

void test('retired listener cleanup failure waits for the healthy listener at shutdown', async () => {
  const gate = batchDeferred<void>();
  const failure = Error('synthetic cleanup');
  const first = listener('error', async () => {
    throw failure;
  });
  const second = listener('active', () => gate.promise);
  const { bridge, retired } = serve(first.endpoint, second.endpoint);
  await setImmediate();
  let finished = false;
  const closing = assert
    .rejects(bridge.close(), (error: unknown) => error === failure)
    .finally(() => {
      finished = true;
    });
  try {
    await setImmediate();
    assert.deepEqual(retired, [first.endpoint]);
    assert.equal(second.closes(), 1);
    assert.equal(finished, false);
  } finally {
    gate.resolve();
    await closing;
  }
  assert.deepEqual([first.closes(), second.closes()], [1, 1]);
});
