import assert from 'node:assert/strict';
import { test } from 'node:test';

import { idleSellersFor, spareIdle } from '@gyblos/buyer/idle-sparing';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';

import { batchQuote } from './support/batch-quote';

void test('withholding idle-deposit freeing applies to the unpinned request only, not to other requests to the same seller', async () => {
  const { quote } = await batchQuote();
  const winner = (requestId: string) => ({
    nodeId: 'A',
    quote: { ...quote, offer: { ...quote.offer, requestId } },
  });
  const state = {};
  const idleSellers = idleSellersFor(state, () => []);
  const freeIdle = (requestId: string) => idleSellers(requestId) === undefined;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: Record<string, boolean> = {};
  const ports: BuyerRoutePorts<string> = {
    free: async () => assert.fail('free route'),
    select: async () => assert.fail('select'),
    async paid(chosen) {
      const requestId = chosen.quote.offer.requestId;
      seen[requestId] = freeIdle(requestId);
      if (requestId === 'first') await held;
      return requestId;
    },
  };
  const signal = new AbortController().signal;
  const spared = spareIdle(
    state,
    {},
    {
      usable: async () => ['B'],
      held: async () => [],
      stopped: () => [],
      requote: async () => assert.fail('requote'),
      instead: async () => assert.fail('free seller'),
    },
    () => undefined,
    ports,
  );
  const first = spared.paid(winner('first'), signal);
  assert.equal(freeIdle('other'), true);
  assert.equal(await spared.paid(winner('second'), signal), 'second');
  release();
  assert.equal(await first, 'first');
  assert.deepEqual(seen, { first: false, second: false });
  assert.equal(freeIdle('first'), true);
});
