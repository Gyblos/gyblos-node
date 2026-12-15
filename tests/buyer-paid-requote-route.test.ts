import assert from 'node:assert/strict';
import test from 'node:test';

import { paidRequote } from '@gyblos/buyer/paid-attempt';
import type { BuyerRouteSelection } from '@gyblos/node/buyer-routing';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';

import { batchConversation } from './support/batch-conversation';
import { noUnresolved } from './support/requote-fixtures';

void test('the re-quote route leaves the rates unbounded and keeps the confirmed maxAtomic', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2);
  const nodeId = first.offer.nodeId;
  const routes: BuyerRouteSelection[] = [];
  const requote = paidRequote(
    async (_excluded, _signal, route) => {
      routes.push(route);
      return { nodeId, quote: second };
    },
    new AbortController().signal,
    false,
    noUnresolved,
  );
  await requote({ nodeId, quote: first });
  assert.equal(routes.length, 1);
  assert.equal(
    routes[0]?.priceCeilings.inputAtomicPerMtok,
    PUBLIC_RECORD_LIMITS.maxAtomic,
  );
  assert.equal(
    routes[0]?.priceCeilings.outputAtomicPerMtok,
    PUBLIC_RECORD_LIMITS.maxAtomic,
  );
  assert.equal(routes[0]?.maxAtomic, first.offer.maxAtomic);
});

void test('a seller that copies the confirmed maxAtomic into an unchanged quote is accepted', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2);
  const nodeId = first.offer.nodeId;
  const requote = paidRequote(
    async (_excluded, _signal, route) => ({
      nodeId,
      quote: {
        ...second,
        offer: {
          ...second.offer,
          maxAtomic: route.maxAtomic ?? second.offer.maxAtomic,
        },
      },
    }),
    new AbortController().signal,
    false,
    noUnresolved,
  );
  const next = await requote({ nodeId, quote: first });
  assert.equal(next.quote.offer.maxAtomic, first.offer.maxAtomic);
});
