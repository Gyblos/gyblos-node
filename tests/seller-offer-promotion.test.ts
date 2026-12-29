import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';

import { BUDGET, remaining } from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

void test('a designated paid offer requires an explicit positive promotion budget before any reservation', async (context) => {
  for (const amount of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const { live, calls, serve, request, peer, credit } =
      await welcomeFixture();
    context.after(() => credit.sqlite.raw.close());
    if (amount === undefined) delete live.offer.promotionBudgetUsdMicros;
    else live.offer.promotionBudgetUsdMicros = amount;
    const response = await serve().respond(
      request,
      peer,
      new AbortController().signal,
    );
    assert.equal(response.error?.code, FREE_EXECUTION_CODES.UNSUPPORTED);
    assert.deepEqual(calls, []);
    assert.equal(remaining(credit), BUDGET);
  }
});
