import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FREE_METERING } from '@gyblos/node/constants';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  declaredSeller,
  input,
} from './support/batch-declared-seller';

void test('a declared input count above the byte ceiling is refused and the seller is reported as overbilled', async (t) => {
  const overbilled: string[] = [];
  const f = await blockProduct({
    offer: declaredSeller(4),
    declared: true,
    onOverbilled: (nodeId) => overbilled.push(nodeId),
  });
  t.after(f.close);
  const ceiling =
    'synthetic input'.length + FREE_METERING.declaredTemplateTokens;
  const inflated = ceiling + 1;
  const original = f.service.exchange.bind(f.service);
  t.mock.method(
    f.service,
    'exchange',
    async (...args: Parameters<typeof original>) => {
      const reply = await original(...args);
      if (args[0].method === BATCH_METHODS.EXECUTE) {
        const row = reply as { value?: { usage?: { inputTokens?: number } } };
        if (row.value?.usage && typeof row.value.usage.inputTokens === 'number')
          row.value.usage.inputTokens = inflated;
      }
      return reply;
    },
  );
  await assert.rejects(
    f.buyer.execute(await f.offers.quote(1, DECLARED), input(f.offers)),
  );
  assert.deepEqual(overbilled, ['34'.repeat(32)]);
});

void test('a declared input count within the byte ceiling is approved without an overbilled report', async (t) => {
  const overbilled: string[] = [];
  const f = await blockProduct({
    offer: declaredSeller(4),
    declared: true,
    onOverbilled: (nodeId) => overbilled.push(nodeId),
  });
  t.after(f.close);
  await f.buyer.execute(await f.offers.quote(1, DECLARED), input(f.offers));
  assert.deepEqual(overbilled, []);
});
