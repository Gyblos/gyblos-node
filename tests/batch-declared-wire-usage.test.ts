import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  declaredSeller,
  input,
  PRICES,
} from './support/batch-declared-seller';

void test('a declared off answer whose provider reports reasoning tokens is still delivered, and billed without them', async (t) => {
  const f = await blockProduct({
    offer: declaredSeller(60, 'hola mundo', 57),
    declared: true,
  });
  t.after(f.close);
  const value = await f.buyer.execute(
    await f.offers.quote(1, DECLARED),
    input(f.offers),
  );
  assert.equal(value.text, 'hola mundo');
  assert.equal(
    f.f.buyer.snapshot().cumulativeAtomic,
    String(chargeV2({ input: 7, output: 3 }, PRICES)),
  );
});

void test('a recounted off answer whose engine reports reasoning tokens is still delivered', async (t) => {
  const f = await blockProduct({
    offer: (offers) => {
      offers.generate(async (input) => {
        await input.onText?.('aa ');
        return {
          text: 'aa ',
          finishReason: ENGINE_DONE_REASONS.STOP,
          usage: {
            inputTokens: 2,
            outputTokens: 3,
            reasoningTokens: 2,
            totalDurationNs: 0,
            loadDurationNs: 0,
            inputDurationNs: 0,
            outputDurationNs: 0,
          },
        };
      });
    },
  });
  t.after(f.close);
  const value = await f.buyer.execute(
    await f.offers.quote(1),
    f.offers.input,
    undefined,
  );
  assert.equal(value.text, 'aa ');
});
