import assert from 'node:assert/strict';
import test from 'node:test';

import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { listedPrices } from '@gyblos/node/seller-offer';
import {
  FREE_CREDIT,
  FREE_EXECUTION_CODES,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';

import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
  USE_B,
} from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

const { reservePath, reportPath } = FREE_CREDIT;

for (const [inputPrice, hold, spent] of [
  ['1000000', 26, 18],
  ['0', 21, 13],
] as const) {
  void test(
    'a small seller promotion covers a bounded request at input price ' +
      inputPrice +
      ' despite a larger buyer ceiling',
    async (t) => {
      const { live, credit, calls, serve, peer, ask } = await welcomeFixture();
      t.after(() => credit.sqlite.raw.close());
      live.offer.promotionBudgetUsdMicros = 50_000;
      assert.equal(live.offer.kind, OFFER_PRICING_KINDS.PAID);
      live.offer.prices.inputAtomicPerMtok = inputPrice;
      const request = await ask({
        prices: listedPrices(live.offer),
        maxAtomic: '100000',
      });
      const held: unknown[] = [];
      const refunds: number[] = [];
      const service = serve(undefined, async (...args) => {
        held.push(args);
        return async (unused) => {
          refunds.push(unused);
        };
      });
      const response = await service.respond(request, peer, t.signal);
      assert.deepEqual(held, [[live.offer.modelId, 50_000, hold]]);
      assert.ok(response.result);
      assert.deepEqual(refunds, [hold - spent]);
      assert.deepEqual(calls, [reservePath, 'generate', reportPath]);
      const [row] = credit.dump('credit_reservations');
      assert.equal(row?.reserved_usd_micros, 100_000);
      assert.equal(row?.actual_usd_micros, spent);
      assert.equal(remaining(credit), BUDGET - spent);
    },
  );
}

void test('an unexpected final count beyond the seller hold but under the buyer ceiling refunds an undelivered answer', async (t) => {
  const { live, credit, serve, peer, request } = await welcomeFixture();
  t.after(() => credit.sqlite.raw.close());
  live.meter = {
    ...live.meter,
    usage: () => ({ inputTokens: 25, outputTokens: 6 }),
  };
  const refunds: number[] = [];
  const service = serve(undefined, async () => async (unused) => {
    refunds.push(unused);
  });
  const result = await service.respond(request, peer, t.signal);
  assert.equal(result.error?.code, FREE_EXECUTION_CODES.LIMIT);
  assert.deepEqual(refunds, [26]);
  assert.equal(remaining(credit), BUDGET);
  assert.equal(credit.dump('credit_reservations')[0]?.actual_usd_micros, 0);
});

void test('an almost empty grant requires a smaller signed ceiling and cannot be charged past it', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  assert.equal(
    (
      await credit.post(
        reservePath,
        await reserveBody(grant, { maxUsdMicros: BUDGET - 26 }),
      )
    ).status,
    200,
  );
  assert.equal(
    (await credit.post(reportPath, await reportBody(USE_A, BUDGET - 26)))
      .status,
    200,
  );
  const excessive = await reserveBody(grant, {
    useId: USE_B,
    maxUsdMicros: 100_000,
  });
  assert.equal((await credit.post(reservePath, excessive)).status, 402);
  assert.equal(remaining(credit), 26);
  const body = await reserveBody(grant, { useId: USE_B, maxUsdMicros: 26 });
  const result = await credit.post(reservePath, body);
  assert.equal(result.status, 200);
  assert.equal(result.body.reservedUsdMicros, 26);
  assert.equal(remaining(credit), 0);
  const excess = await credit.post(reportPath, await reportBody(USE_B, 27));
  assert.equal(excess.status, 422);
  assert.equal(excess.body.error, CREDIT_CODES.USAGE_EXCEEDS_RESERVATION);
  assert.equal(remaining(credit), 0);
  assert.equal(
    (await credit.post(reportPath, await reportBody(USE_B, 18))).status,
    200,
  );
  assert.equal(remaining(credit), 8);
});

void test('the Worker rejects private seller limits on ordinary and cache-aware reserves', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  for (const cachedInput of [undefined, 0]) {
    const body = await reserveBody(grant, { cachedInput });
    for (const extra of [
      { reservedUsdMicros: 26 },
      { promotionBudgetUsdMicros: 50_000 },
      { reservedUsdMicros: 26, promotionBudgetUsdMicros: 50_000 },
    ]) {
      const reply = await credit.post(reservePath, { ...body, ...extra });
      assert.equal(reply.status, 400);
      assert.equal(reply.body.error, CREDIT_CODES.INVALID_REQUEST);
    }
  }
  assert.equal(remaining(credit), BUDGET);
  assert.deepEqual(credit.dump('credit_reservations'), []);
});

void test('the seller never lowers the hold below request cost to fit a smaller buyer ceiling', async (t) => {
  const { credit, calls, serve, peer, ask } = await welcomeFixture();
  t.after(() => credit.sqlite.raw.close());
  const request = await ask({ maxAtomic: '25' });
  const response = await serve().respond(request, peer, t.signal);
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.LIMIT);
  assert.deepEqual(calls, []);
  assert.equal(remaining(credit), BUDGET);
});
