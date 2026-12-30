import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkPromotions } from './offer-promo-local';
import { localOffers } from './offer-seller-local';
import { validatorChannel } from './offer-validator-local';

void test(
  'local validator closes synthetic two-response channel after live engine inference',
  { timeout: 175_000 },
  async (t) => {
    const { free, paid } = await localOffers(t);
    await checkPromotions(t, free, paid);
    const { seller, buyer, terms } = await validatorChannel(
      t,
      '12'.repeat(32),
      '34'.repeat(32),
    );
    let cumulative = 0;
    for (let index = 0; index < 2; index++) {
      const request = {
        requestId: (index + 1).toString(16).padStart(32, '0'),
        requestDigest: (index + 10).toString(16).padStart(64, '0'),
        maxAtomic: '10000',
      };
      await buyer.begin(request);
      await seller.reserve(request, terms.buyerNodeId);
      const held = paid.reserve();
      assert.ok(held);
      const response = await held.engine.generate({
        prompt: 'Say blue.',
        maxTokens: 10,
        signal: t.signal,
      });
      assert.ok(response.text.trim().length > 0);
      const amount = Buffer.byteLength(response.text, 'utf8') * 10;
      const bill = await seller.finish(request.requestId, String(amount));
      const signed = await buyer.approve(
        bill,
        String(new TextEncoder().encode(response.text).length * 10),
      );
      await seller.accept(bill, signed, terms.buyerNodeId);
      await buyer.acknowledge(request.requestId);
      cumulative += amount;
      assert.equal(buyer.snapshot().cumulativeAtomic, String(cumulative));
      t.diagnostic(
        'paid request ' +
          index +
          ' generated tokens ' +
          response.usage.outputTokens +
          ' cumulative synthetic charge ' +
          cumulative,
      );
    }
    const settlement = await seller.close();
    assert.equal(settlement.chargedAtomic, String(cumulative));
    assert.equal(settlement.refundedAtomic, String(1_000_000 - cumulative));
    t.diagnostic(
      'synthetic charge ' +
        settlement.chargedAtomic +
        ' refund ' +
        settlement.refundedAtomic,
    );
  },
);
