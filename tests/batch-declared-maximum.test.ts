import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  declaredSeller,
  input,
  PRICES,
} from './support/batch-declared-seller';
import { RARE_SAMPLES } from './support/token-samples';

const ANSWER = 16;

void test('a question whose signed maximum does not cover its text never reaches the engine', async (t) => {
  const f = await blockProduct({
    offer: declaredSeller(4),
    declared: true,
    depositAtomic: '100000',
  });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1, DECLARED), input(f.offers));
  const { channelId, cumulativeAtomic } = f.f.buyer.snapshot();
  const content = RARE_SAMPLES.letters.text;
  const asked = async (index: number, inputTokens: number) => {
    const quote = await f.offers.quote(index, {
      ...DECLARED,
      maxTokens: ANSWER,
      maxAtomic: questionMaximumAtomic(inputTokens, ANSWER, PRICES, '100000'),
      model: { ...f.offers.live.model, contextTokens: 32_768 },
    });
    f.offers.live.model = quote.offer.model;
    return f.service.exchange(
      {
        version: BATCH_CHANNEL.version,
        requestId: 'cd'.repeat(16),
        method: BATCH_METHODS.EXECUTE,
        params: buildBatchExecutionRequest(channelId, quote, {
          messages: [{ role: 'user', content }],
          maxTokens: ANSWER,
        }),
      },
      f.f.terms.buyerNodeId,
      AbortSignal.timeout(5000),
    );
  };
  const before = f.offers.generations();
  await assert.rejects(asked(2, content.length / 4), {
    code: PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
  });
  assert.equal(f.offers.generations(), before);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, cumulativeAtomic);
  await asked(3, content.length);
  assert.equal(f.offers.generations(), before + 1);
});
