import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { managedBuyer } from '@gyblos/gateway/host';
import {
  approvalFor,
  channelCost,
  grossPrices,
  priceFor,
  ratesFor,
} from '@gyblos/gateway/managed-pricing';
import { usage } from '@gyblos/gateway/usage';
import { readChat } from '@gyblos/gateway/view';

import { asMap } from './support/gateway';
import {
  managedGateway,
  merchantModel,
  paidInput,
  paidReply,
} from './support/gateway-managed';
import { ask, options } from './support/gateway-managed-buyer';

const cached = { ...merchantModel, cachedInputAtomicPerMtok: '0' };
const counts = { input: 10, output: 5, cachedInputTokens: 5 };

function discountedReply(cachedTokens: unknown = counts.cachedInputTokens) {
  const reply = paidReply();
  const payment = reply.gyblos_payment;
  const approvedAtomic = '148';
  return {
    ...reply,
    usage: {
      ...reply.usage,
      prompt_tokens_details: { cached_tokens: cachedTokens },
    },
    gyblos_payment: {
      ...payment,
      expectedAtomic: approvedAtomic,
      session: { ...payment.session, approvedAtomic },
    },
  };
}

void test('managed rates discount only reported input and keep the undiscounted maximum', () => {
  assert.deepEqual(ratesFor(cached), {
    ...ratesFor(merchantModel),
    cachedInputMicrosPerMillion: 0,
  });
  assert.deepEqual(grossPrices(cached), {
    ...grossPrices(merchantModel),
    cachedInputAtomicPerMtok: '0',
  });
  assert.equal(priceFor(cached, counts), 150);
  assert.equal(channelCost(cached, counts), 148n);
  const price = { ...cached, cachedInputAtomicPerMtok: '150001' };
  assert.equal(priceFor(price, counts), 151);
  assert.equal(channelCost(price, counts), 149n);
  assert.equal(ratesFor(price).cachedInputMicrosPerMillion, 158732);
  assert.equal(grossPrices(price).cachedInputAtomicPerMtok, '156002');
  assert.equal(approvalFor(paidReply(), price, 5).costMicros, 200);
  for (const rate of ['9450001', '01', '-1', '0.1']) {
    const bad = { ...cached, cachedInputAtomicPerMtok: rate };
    assert.throws(() => ratesFor(bad));
    assert.throws(() => grossPrices(bad));
  }
});

void test('managed capture validates cache evidence against the approved channel amount', () => {
  const reply = discountedReply();
  for (const object of ['chat.completion', 'chat.completion.chunk']) {
    const result = approvalFor({ ...reply, object }, cached, 5);
    assert.equal(result.costMicros, 150);
    assert.equal(result.cachedInputTokens, 5);
  }
  for (const n of [11, -1, null, '5', 5.1, 0])
    assert.throws(() => approvalFor(discountedReply(n), cached, 5));
  assert.throws(() => approvalFor(reply, merchantModel, 5));
  assert.equal(priceFor(merchantModel, counts), 200);
  assert.equal(channelCost(merchantModel, counts), 197n);
  for (const cachedInputTokens of [-1, 11, 4.2]) {
    const invalid = { ...counts, cachedInputTokens };
    assert.throws(() => priceFor(merchantModel, invalid));
    assert.throws(() => channelCost(merchantModel, invalid));
  }
  assert.throws(() =>
    approvalFor({ ...paidReply(), usage: reply.usage }, cached, 5),
  );
});

void test('managed capture persists cached reads and releases the unused hold exactly once', async (t) => {
  const f = await managedGateway(t, async () =>
    Response.json(discountedReply()),
  );
  const seller = { ...f.seller, models: [cached] };
  f.configure([seller]);
  await f.fund();
  const key = await f.spend();
  const models = await asMap(await f.request('/v1/models', undefined, '', key));
  assert.ok(Array.isArray(models.data));
  const listed = models.data
    .filter(record)
    .find((row) => row.id === paidInput.model);
  assert.equal(listed?.cachedInputMicrosPerMillion, 0);
  assert.equal(listed?.maxChargeMicros, 581920);
  const forged = { ...paidInput, usage: discountedReply().usage };
  assert.equal((await f.post(key, forged)).status, 400);
  assert.equal(f.calls.length, 0);
  const response = await f.post(key);
  assert.equal(response.status, 200);
  const body = await asMap(response);
  assert.deepEqual(body.usage, discountedReply().usage);
  const state = await f.balance();
  assert.equal(state.availableMicros, 4999850);
  assert.equal(state.heldMicros, 0);
  const row = f.db.raw
    .prepare(
      'SELECT cached_input_rate,cached_input,cost,approved FROM managed_calls WHERE id=?',
    )
    .get(response.headers.get('x-request-id'));
  assert.ok(row);
  assert.deepEqual(
    { ...row },
    {
      cached_input_rate: '0',
      cached_input: 5,
      cost: 150,
      approved: '148',
    },
  );
  f.configure([{ ...seller, transport: 'https' }]);
  assert.equal((await f.post(key)).status, 503);
  assert.equal(f.calls.length, 1);
});

void test('the native connector forwards the optional cache ceiling including zero', async () => {
  const calls: (string | null)[] = [];
  const service = managedBuyer(options(), async (request) => {
    calls.push(request.headers.get('gyblos-managed-cached-input-per-mtok'));
    return Response.json({}, { status: 400 });
  });
  const task = ask();
  await service.run(
    'chat',
    { ...task, prices: { ...task.prices, cachedInputAtomicPerMtok: '0' } },
    new AbortController().signal,
  );
  assert.deepEqual(calls, ['0']);
});

void test('the playground shows cached input as part of the input for JSON and SSE', async () => {
  const detail = { ...paidReply(), usage: discountedReply().usage };
  const stream = new Response(
    'data: ' + JSON.stringify(detail) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
  for (const response of [Response.json(detail), stream]) {
    assert.deepEqual(await readChat(response, () => {}), counts);
  }
  assert.deepEqual(usage(discountedReply(0)), {
    ...counts,
    cachedInputTokens: 0,
  });
  for (const invalid of ['5', -1, 5.5, 11, null]) {
    assert.deepEqual(usage(discountedReply(invalid)), { input: 10, output: 5 });
  }
});
