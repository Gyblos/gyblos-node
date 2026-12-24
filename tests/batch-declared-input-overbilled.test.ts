import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import { FREE_METERING, OVERBILLED_KINDS } from '@gyblos/node/constants';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import { blockProduct } from './support/batch-block-product';
import {
  DECLARED,
  declaredSeller,
  input,
  PRICES,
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

const LONG_QUESTION =
  'the seller reads the whole conversation again before each answer '.repeat(
    30,
  );
const prices = { ...PRICES, inputAtomicPerMtok: '0' };

for (const [what, outputTokens] of [
  ['the input', 1],
  [
    'the input and the output',
    'ok'.length + FREE_METERING.declaredTemplateTokens,
  ],
] as const)
  void test(`an answer with ${what} above what the text can hold is paid, and reported once`, async (t) => {
    const reports: string[][] = [];
    const f = await blockProduct({
      offer: (offers) => {
        declaredSeller(outputTokens, 'ok')(offers);
        offers.live.offer = { ...offers.live.offer, prices } as never;
      },
      declared: true,
      onOverbilled: (...report) => reports.push(report),
    });
    t.after(f.close);
    const question = {
      ...f.offers.input,
      messages: [{ role: FREE_CHAT_ROLES.USER, content: LONG_QUESTION }],
      maxTokens: 100,
    };
    const execute = f.service.exchange.bind(f.service);
    t.mock.method(
      f.service,
      'exchange',
      async (...args: Parameters<typeof execute>) => {
        const reply = await execute(...args);
        if ('value' in reply && 'usage' in reply.value)
          reply.value.usage.inputTokens = LONG_QUESTION.length;
        return reply;
      },
    );
    const quote = await f.offers.quote(1, { ...DECLARED, prices });
    const answer = await f.buyer.execute(quote, question as never);
    assert.equal(answer.text, 'ok');
    assert.equal(
      f.f.buyer.snapshot().cumulativeAtomic,
      String(chargeV2({ input: 0, output: outputTokens }, prices)),
    );
    assert.deepEqual(reports, [['34'.repeat(32), OVERBILLED_KINDS.INFLATED]]);
  });
