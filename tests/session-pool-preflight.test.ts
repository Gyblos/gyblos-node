// An asynchronous preflight may never clear a newer uncertain obligation or enable a free prompt.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';
import { poolUnresolved } from './support/pool-unresolved';

void test('a stale preflight scan cannot clear uncertainty observed after it inspected live A', async (t) => {
  const fixture = await multisellerLoopback();
  const aStarted = batchDeferred<void>();
  const failA = batchDeferred<void>();
  const retryingSettlement = batchDeferred<void>();
  const resumeSettlement = batchDeferred<void>();
  let armed = false;
  let scanned: string[] = [];
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    pool: async () => {
      const pool = await fixture.options.pool();
      let uncertain = false;
      return {
        ...pool,
        resolve: async (...args) => {
          if (args[0] !== fixture.a.terms.sellerNodeId)
            return pool.resolve(...args);
          if (uncertain) {
            retryingSettlement.resolve();
            await resumeSettlement.promise;
          }
          const settled = await pool.resolve(...args);
          uncertain = !settled;
          return settled;
        },
        list: async () => {
          const rows = await pool.list();
          if (armed) {
            armed = false;
            scanned = rows.map((row) => row.terms.sellerNodeId);
            failA.resolve();
            await retryingSettlement.promise;
          }
          return rows;
        },
      };
    },
  });
  const noSeller = new Error('No eligible sellers');
  const router = createBuyerRouter({
    noCandidates: (error) => error === noSeller,
    policy: parseBuyerRoutingPolicy(),
    priceCeilings: {
      inputAtomicPerMtok: '9000000',
      outputAtomicPerMtok: '9000000',
    },
    unresolved: buyer.unresolved,
    reference: async () => undefined,
  });
  t.after(async () => {
    resumeSettlement.resolve();
    retryingSettlement.resolve();
    failA.resolve();
    await router.close();
    await buyer.close();
    await fixture.close();
  });
  const other = fixture.offers[1]!;
  await buyer.execute(
    await other.quote(1),
    other.input,
    AbortSignal.timeout(3000),
  );
  await fixture.b.seller().close();
  await buyer.reconcile(AbortSignal.timeout(3000));
  const offer = fixture.offers[0]!;
  offer.generate(async () => {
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
  const paid = await offer.quote(2);
  const quote = await offer.quote(3, {
    maxAtomic: '0',
    prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
  });
  const aDone = buyer.execute(paid, offer.input, AbortSignal.timeout(3000));
  await Promise.race([
    aStarted.promise,
    aDone.then(() => assert.fail('Expected live generation')),
  ]);
  armed = true;
  const { nodeId } = quote.offer;
  let writes = 0;
  const free = router.execute(
    {
      select: async (excluded) => {
        if (excluded.has(nodeId)) throw noSeller;
        return { nodeId, quote };
      },
      paid: async () => assert.fail('free quote'),
      free: async () => {
        buyer.checkBeforeExternalExecution(nodeId);
        writes++;
        return 'synthetic answer';
      },
    },
    AbortSignal.timeout(3000),
  );
  await assert.rejects(free, { code: PAID_BUYER_CODES.UNRESOLVED });
  assert.throws(() => buyer.checkBeforeExternalExecution(nodeId), {
    code: SESSION_CODES.UNVERIFIED,
  });
  const otherId = fixture.b.terms.sellerNodeId;
  assert.deepEqual(scanned.sort(), [nodeId, otherId].sort());
  buyer.checkBeforeExternalExecution(otherId);
  assert.ok(buyer.ownsRequest(paid.offer.requestId, paid.offer.nodeId));
  resumeSettlement.resolve();
  await aDone;
  assert.equal(
    writes,
    0,
    'a newer uncertain obligation must survive the stale scan',
  );
  assert.equal(await poolUnresolved(buyer), true);
});
