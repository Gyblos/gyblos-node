// An asynchronous preflight may never clear a newer uncertain obligation or enable a free prompt.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

void test('a stale preflight scan cannot clear uncertainty observed after it inspected live A', async (t) => {
  const fixture = await multisellerLoopback();
  const paused = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const aStarted = batchDeferred<void>();
  const failA = batchDeferred<void>();
  let armed = false;
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    pool: async () => {
      const pool = await fixture.options.pool();
      return {
        ...pool,
        list: async () => {
          const rows = await pool.list();
          if (armed) {
            armed = false;
            paused.resolve();
            await resume.promise;
          }
          return rows;
        },
      };
    },
  });
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(),
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: buyer.unresolved,
    reference: async () => undefined,
  });
  t.after(async () => {
    resume.resolve();
    failA.resolve();
    await router.close();
    await buyer.close();
    await fixture.close();
  });
  for (const [index, offer] of fixture.offers.entries())
    await buyer.execute(
      await offer.quote(index + 1),
      offer.input,
      AbortSignal.timeout(3000),
    );
  await fixture.b.seller().close();
  await buyer.reconcile(AbortSignal.timeout(3000));
  fixture.offers[0]!.generate(async () => {
    aStarted.resolve();
    await failA.promise;
    return {
      text: 'ok!',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  t.mock.method(fixture.a.seller(), 'accept', async () => {
    throw new Error('Synthetic A failure');
  });
  const aDone = assert.rejects(
    buyer.execute(
      await fixture.offers[0]!.quote(3),
      fixture.offers[0]!.input,
      AbortSignal.timeout(3000),
    ),
  );
  await aStarted.promise;
  armed = true;
  const quote = await fixture.offers[0]!.quote(4, {
    maxAtomic: '0',
    prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  });
  let writes = 0;
  const free = router
    .execute(
      {
        select: async () => ({ nodeId: quote.offer.nodeId, quote }),
        paid: async () => assert.fail('free quote'),
        free: async () => {
          buyer.checkBeforeExternalExecution(quote.offer.nodeId);
          writes++;
          return 'synthetic answer';
        },
      },
      AbortSignal.timeout(3000),
    )
    .then(
      () => true,
      () => false,
    );
  await paused.promise;
  failA.resolve();
  const wait = AbortSignal.timeout(3000);
  while (true) {
    try {
      buyer.checkBeforeExternalExecution(quote.offer.nodeId);
    } catch {
      break;
    }
    wait.throwIfAborted();
    await setImmediate();
  }
  resume.resolve();
  const delivered = await free;
  await aDone;
  assert.equal(
    writes,
    0,
    'a newer uncertain obligation must survive the stale scan',
  );
  assert.equal(delivered, false);
  assert.equal(await poolUnresolved(buyer), true);
});
