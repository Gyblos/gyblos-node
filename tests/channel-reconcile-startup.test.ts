import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { multisellerLoopback } from './support/multiseller-session';

void test('a restarted buyer checks a channel of the previous run once, a minute after its last use', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const seller = f.a.terms.sellerNodeId;
  const offers = f.offers[0]!;
  const first = createBuyerSessionPool(f.options);
  await first.execute(await offers.quote(1), offers.input, t.signal);
  await first.close();
  const lastUse = f.a.now();
  f.a.time(lastUse + 1);
  const restarted = createBuyerSessionPool(f.options);
  t.after(restarted.close);
  const checks = async (sinceLastUse: number) => {
    f.a.time(lastUse + sinceLastUse);
    const before = f.observations.get(seller) ?? 0;
    await restarted.returnExpired(t.signal);
    return (f.observations.get(seller) ?? 0) - before;
  };
  assert.equal(await checks(1), 0);
  assert.equal(await checks(BATCH_SESSION_DEFAULTS.expiredCheckMs - 1), 0);
  assert.equal(await checks(BATCH_SESSION_DEFAULTS.expiredCheckMs), 1);
  assert.equal(await checks(2 * BATCH_SESSION_DEFAULTS.expiredCheckMs), 0);
});
