import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { multisellerLoopback } from './support/multiseller-session';

async function waitUntil(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function stalledSummary(t: { after(run: () => Promise<void>): void }) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    operationMs: 2000,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  const [a, b] = f.offers;
  await buyer.execute(await a!.quote(1), a!.input, signal);
  f.stall(f.a.terms.sellerNodeId);
  const observed = f.observations.get(f.a.terms.sellerNodeId) ?? 0;
  const summary = buyer.reconcile(signal);
  summary.catch(() => undefined);
  await waitUntil(
    () => (f.observations.get(f.a.terms.sellerNodeId) ?? 0) > observed,
  );
  return { buyer, signal, a: a!, b: b!, summary };
}

void test('a summary stalled on a seller that never answers does not make a paid request to another seller fail busy', async (t) => {
  const { buyer, signal, b, summary } = await stalledSummary(t);
  const paid = await buyer.execute(await b.quote(2), b.input, signal).then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.equal(paid, undefined);
  await summary;
});

void test('a summary stalled on a seller still refuses a paid request to that same seller as never sent', async (t) => {
  const { buyer, signal, a, summary } = await stalledSummary(t);
  const refused = await buyer.execute(await a.quote(2), a.input, signal).then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(refused instanceof UnsentSellerBusyError);
  assert.equal(refused.neverSent, true);
  await summary;
});
