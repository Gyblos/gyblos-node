import assert from 'node:assert/strict';
import { addAbortListener } from 'node:events';
import { test, type TestContext } from 'node:test';

import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';
import { CHECK_LEFT_MS, heldEngineCheck } from './support/engine-check';

async function paidSeller(t: TestContext) {
  const f = await blockProduct();
  t.after(f.close);
  const check = heldEngineCheck(f.offers.live, f.f.now);
  t.after(async () => {
    check.finish();
    await check.observation.stop();
  });
  const refused = async (
    quote: Awaited<ReturnType<typeof f.offers.quote>>,
    code: string,
  ) => {
    const before = f.f.buyer.snapshot().cumulativeAtomic;
    const generations = f.offers.generations();
    await assert.rejects(
      f.buyer.execute(quote, f.offers.input),
      (error: unknown) =>
        error instanceof BatchChannelError && error.code === code,
    );
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, before);
    assert.equal(f.offers.generations(), generations);
  };
  return { ...f, check, refused };
}

void test('a question paid during an engine check is answered from its channel, and cancels the check', async (t) => {
  const { f, buyer, offers, check } = await paidSeller(t);
  await buyer.execute(await offers.quote(1), offers.input);
  const first = BigInt(f.buyer.snapshot().cumulativeAtomic);
  const quote = await offers.quote(2);
  const { done, signal } = await check.begin();
  addAbortListener(signal, () => check.finish());
  await buyer.execute(quote, offers.input);
  assert.equal(signal.aborted, true);
  assert.equal(await done, false);
  assert.equal(BigInt(f.buyer.snapshot().cumulativeAtomic), first * 2n);
  assert.deepEqual(f.calls, ['deposit']);
  assert.equal(offers.generations(), 2);
});

void test('a channel opens and its first question is answered during an engine check', async (t) => {
  const { f, buyer, offers, check } = await paidSeller(t);
  const quote = await offers.quote(1);
  const { signal } = await check.begin();
  addAbortListener(signal, () => check.finish());
  await buyer.execute(quote, offers.input);
  assert.equal(signal.aborted, true);
  assert.notEqual(f.buyer.snapshot().cumulativeAtomic, '0');
  assert.deepEqual(f.calls, ['deposit']);
  assert.equal(offers.generations(), 1);
});

for (const [name, result] of [
  ['fails', new Error('Synthetic dead engine')],
  ['finds another model', { digest: 'another' }],
] as const)
  void test(`a price given during a check that then ${name} is refused and nothing is paid`, async (t) => {
    const { buyer, offers, check, refused } = await paidSeller(t);
    await buyer.execute(await offers.quote(1), offers.input);
    const { done } = await check.begin();
    const quote = await offers.quote(2);
    check.finish(result);
    assert.equal(await done, false);
    await refused(quote, PAID_EXECUTION_CODES.ENGINE);
  });

void test('a paid question is refused while a check runs past the end of the previous one', async (t) => {
  const { f, buyer, offers, check, refused } = await paidSeller(t);
  await buyer.execute(await offers.quote(1), offers.input);
  await check.begin();
  f.time(f.now() + CHECK_LEFT_MS);
  await refused(await offers.quote(2), PAID_EXECUTION_CODES.BUSY);
});
