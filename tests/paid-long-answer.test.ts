import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  declaredSeller,
  inputFor,
  PRICES,
} from './support/batch-declared-seller';

const CONTEXT = 131_072;

async function longAnswer(t: TestContext, tokens: number, maxAtomic: string) {
  const text = 'word '.repeat(tokens);
  const f = await blockProduct({
    offer: (offers) => {
      declaredSeller(tokens, text)(offers);
      offers.live.model = { ...offers.live.model, contextTokens: CONTEXT };
    },
    declared: true,
    depositAtomic: '1000000',
  });
  t.after(f.close);
  const { maxOutputTokens } = BATCH_CHANNEL;
  const run = async () =>
    f.buyer.execute(
      await f.offers.quote(1, {
        ...DECLARED,
        maxTokens: maxOutputTokens,
        maxAtomic,
        model: { ...f.offers.live.model, contextTokens: CONTEXT },
      }),
      inputFor(maxOutputTokens)(f.offers),
    );
  return {
    text,
    run,
    paid: () => f.f.buyer.snapshot().cumulativeAtomic,
  };
}

for (const tokens of [6000, 32_768])
  void test(`a paid answer of ${tokens} tokens arrives whole and is paid once`, async (t) => {
    const { run, paid, text } = await longAnswer(t, tokens, '100000');
    const answer = await run();
    assert.equal(answer.text, text);
    assert.equal(answer.finishReason, ENGINE_DONE_REASONS.STOP);
    assert.equal(answer.usage.outputTokens, tokens);
    assert.equal(
      paid(),
      String(chargeV2({ input: 7, output: tokens }, PRICES)),
    );
  });

void test('a long answer that would cost more than the signed limit is never sent', async (t) => {
  const { run, paid } = await longAnswer(t, 6000, '4096');
  await assert.rejects(run(), { code: 'PAID_EXECUTION_BUDGET_EXHAUSTED' });
  assert.equal(paid(), '0');
});
