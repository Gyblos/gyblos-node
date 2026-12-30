import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { createPromotionBudget } from '@gyblos/node/free-offers';
import type { LiveSellerOffer } from '@gyblos/node/seller-offer-set';
import { FREE_CREDIT, OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { BUDGET, remaining } from '../support/free-credits-usage-helpers';
import { welcomeFixture } from '../support/welcome-spending';
import { localHome } from './offer-engines-local';

export async function checkPromotions(
  t: TestContext,
  free: LiveSellerOffer,
  paid: LiveSellerOffer,
) {
  assert.equal(paid.offer.kind, OFFER_PRICING_KINDS.PAID);
  assert.equal(free.offer.kind, OFFER_PRICING_KINDS.FREE);
  const f = await welcomeFixture();
  t.after(() => f.credit.sqlite.raw.close());
  const offer = f.live.offer;
  assert.equal(offer.kind, OFFER_PRICING_KINDS.PAID);
  const { modelId, reasoning, kind, prices } = offer;
  const calls = f.calls;
  let generated = 0;
  f.live.reserve = () => {
    const hold = paid.reserve();
    if (!hold) return;
    return {
      ...hold,
      readiness: f.live.readiness,
      engine: {
        ...hold.engine,
        generate: async (input) => {
          generated++;
          return hold.engine.generate({ ...input, maxTokens: 1 });
        },
      },
    };
  };
  f.live.offer = { ...free.offer, modelId };
  assert.ok((await f.serve().respond(f.request, f.peer, t.signal)).error);
  f.live.offer = { modelId, reasoning, kind, prices };
  assert.ok((await f.serve().respond(f.request, f.peer, t.signal)).error);
  assert.equal(generated, 0);
  assert.deepEqual(calls, []);
  assert.equal(remaining(f.credit), BUDGET);
  const { promotionBudgetUsdMicros } = paid.offer;
  assert.equal(promotionBudgetUsdMicros, 20_000_000);
  f.live.offer = { ...offer, promotionBudgetUsdMicros };
  const home = await localHome();
  const budget = createPromotionBudget(
    { GYBLOS_HOME: home },
    Date.now,
    () => {},
  );
  const service = f.serve(undefined, budget);
  const accepted = await service.respond(f.request, f.peer, t.signal);
  assert.ok(
    accepted.result?.text,
    JSON.stringify({ code: accepted.error?.code, generated, calls }),
  );
  assert.equal(generated, 1);
  assert.deepEqual(calls, [FREE_CREDIT.reservePath, FREE_CREDIT.reportPath]);
  const spent = BUDGET - remaining(f.credit);
  const { inputTokens, outputTokens } = accepted.result.usage;
  assert.ok(inputTokens > 0 && outputTokens > 0);
  assert.equal(
    spent,
    Math.ceil(
      (inputTokens * Number(f.prices.inputAtomicPerMtok) +
        outputTokens * Number(f.prices.outputAtomicPerMtok)) /
        1_000_000,
    ),
  );
  assert.equal(f.credit.dump('credit_reservations').length, 1);
  assert.ok((await service.respond(f.request, f.peer, t.signal)).error);
  assert.equal(generated, 1);
  assert.equal(remaining(f.credit), BUDGET - spent);
  t.diagnostic(
    'accepted only signed eligible promotion, spend micros ' + spent,
  );
}
