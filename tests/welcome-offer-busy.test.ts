import assert from 'node:assert/strict';
import test from 'node:test';

import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { SellerOfferSet } from '@gyblos/node/seller-offer-set';

import { welcomeFixture } from './support/welcome-spending';

void test('a credit being reserved takes the place of its offer and the seller stays listed', async (t) => {
  const f = await welcomeFixture();
  const now = f.live.readiness().observedAt;
  const { engine, readiness, reserve } = observeControlReadiness(
    f.live.engine,
    now + 60_000,
    () => now,
  );
  Object.assign(f.live, { engine, readiness, reserve });
  const offers = new SellerOfferSet(() => now);
  offers.add(f.live);
  const during: boolean[] = [];
  const post = f.credit.post.bind(f.credit);
  t.mock.method(f.credit, 'post', async (...args: Parameters<typeof post>) => {
    if (!f.calls.includes('generate'))
      during.push(readiness().busy, offers.readiness().busy);
    return post(...args);
  });
  const answer = await f
    .serve()
    .respond(f.request, f.peer, new AbortController().signal);
  assert.equal(answer.result?.text, 'answer');
  assert.deepEqual(during, [true, false]);
});
