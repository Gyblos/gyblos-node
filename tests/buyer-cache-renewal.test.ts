import assert from 'node:assert/strict';
import test from 'node:test';

import { paidRequote, requotedPrice } from '@gyblos/buyer/paid-attempt';
import {
  exceedsCeilings,
  limitPrices,
} from '@gyblos/node/buyer-quote-execution';
import { CACHE_USAGE_OPTION } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchConversation } from './support/batch-conversation';
import { noUnresolved } from './support/requote-fixtures';

const listedPrices = {
  inputAtomicPerMtok: '1000000',
  outputAtomicPerMtok: '1000000',
};
const prices = { ...listedPrices, cachedInputAtomicPerMtok: '0' };
const raised = { ...listedPrices, cachedInputAtomicPerMtok: '1' };
const options = [CACHE_USAGE_OPTION];
const changed = { code: SESSION_CODES.PRICE_CHANGED };

void test('an explicit zero ceiling survives the two-rate listing, fallback and price comparison', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1, { prices, options });
  const nodeId = quote.offer.nodeId;
  assert.deepEqual(limitPrices({ quote, listedPrices }), prices);
  for (const next of [raised, listedPrices]) {
    const winner = {
      nodeId,
      quote: await f.quote(2, { prices: next, options }),
    };
    assert.ok(exceedsCeilings(winner, prices));
    assert.throws(() => requotedPrice(prices, winner), changed);
  }
});

for (const chosen of [false, true]) {
  void test(`a ${chosen ? 'chosen' : 'routed'} seller cannot withdraw or raise a negotiated zero rate during a funded renewal`, async (t) => {
    const f = await batchConversation();
    t.after(f.close);
    const quote = await f.quote(1, { prices, options });
    const nodeId = quote.offer.nodeId;
    for (const authorized of [undefined, listedPrices, prices]) {
      for (const next of [raised, listedPrices, prices]) {
        const replacement = await f.quote(2, { prices: next, options });
        let requested: string | undefined;
        const renew = paidRequote(
          async (_exclude, _signal, route) => {
            requested = route.priceCeilings.cachedInputAtomicPerMtok;
            return { nodeId, quote: replacement, listedPrices };
          },
          new AbortController().signal,
          chosen,
          noUnresolved,
          undefined,
          undefined,
          authorized,
        );
        const pending = renew({ nodeId, quote, listedPrices });
        if (next === prices) assert.equal((await pending).quote, replacement);
        else await assert.rejects(pending, changed);
        assert.equal(requested, '0');
      }
    }
  });
}
