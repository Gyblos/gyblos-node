import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  executeApiKeySession,
  reserveApiKey,
} from '@gyblos/buyer/api-key-execution';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

void test(
  'C02 a failed opener keeps its own hold but releases an authorized sibling that never entered execution',
  { timeout: 30000 },
  async (t) => {
    const width = 2;
    const f = await multisellerLoopback(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      width,
    );
    const generating = batchDeferred<void>();
    const authorized = batchDeferred<void>();
    const proceed = batchDeferred<void>();
    let close: (() => Promise<void>) | undefined;
    t.after(async () => {
      proceed.resolve();
      try {
        await close?.();
      } finally {
        await f.close();
      }
    });
    const { network, mint, buyer, sellerNodeId } = f.a.terms;
    let saved: string | undefined;
    const keys = await createBuyerApiKeys({
      files: {
        read: async () => saved,
        write: async (value) => {
          saved = value;
        },
      },
      scope: { network, mint, payer: buyer },
    });
    t.after(() => keys.close());
    const offers = f.offers[0]!;
    configureBlockEngine(offers);
    const quote = (id: number) => offers.quote(id, { blockWindow: width });
    const root = await quote(2);
    const child = await quote(3);
    const first = keys.operation((await keys.create('First', '1000')).id);
    const second = keys.operation((await keys.create('Second', '1000')).id);
    const operations = new Map([
      [root.offer.requestId, first],
      [child.offer.requestId, second],
    ]);
    const dispatched: string[] = [];
    const pool = createBuyerSessionPool({
      ...f.options,
      meter: blockTestMeter,
      openingSupportsBlocks: true,
      credentialId: (id) => operations.get(id)?.keyId,
      authorizeRequest: async (request, signal) => {
        const operation = operations.get(request.offer.requestId);
        await reserveApiKey(operation, request, signal);
        if (operation === second) {
          authorized.resolve();
          await proceed.promise;
        }
        return operation?.releaseUnsent;
      },
      beforeInference: async (id, _ref, digest) => {
        await operations.get(id)?.bindExecution(id, digest);
      },
      unsentRelease: (id) => operations.get(id)?.releaseUnsent,
      transport: {
        beforeExecute: (request) => {
          dispatched.push(request.quote.offer.requestId);
        },
      },
    });
    close = pool.close;
    await pool.execute(await quote(1), offers.input, t.signal);
    dispatched.length = 0;
    offers.generate(async () => {
      generating.resolve();
      await proceed.promise;
      throw new Error('Interrupted local engine');
    });
    const run = (request: typeof root) =>
      executeApiKeySession(
        operations.get(request.offer.requestId),
        sellerNodeId,
        () => pool.execute(request, offers.input, t.signal),
      );
    const sent = run(root);
    await Promise.race([generating.promise, sent]);
    const pending = run(child);
    await Promise.race([authorized.promise, pending]);
    assert.ok(first.reserved() && second.reserved());
    f.reset();
    await assert.rejects(sent);
    assert.deepEqual(await pool.doubtful(), [sellerNodeId]);
    proceed.resolve();
    await assert.rejects(pending, { code: SESSION_CODES.UNVERIFIED });
    assert.deepEqual(dispatched, [root.offer.requestId]);
    assert.deepEqual(await pool.doubtful(), [sellerNodeId]);
    assert.equal(first.reserved(), true);
    assert.equal(second.reserved(), false);
    const { keys: rows } = await keys.snapshot();
    assert.equal(
      rows.find((row) => row.id === first.keyId)?.reservedAtomic,
      root.offer.maxAtomic,
    );
    assert.equal(
      rows.find((row) => row.id === second.keyId)?.reservedAtomic,
      '0',
    );
    assert.ok(rows.every((row) => row.spentAtomic === '0'));
  },
);

for (const late of [false, true])
  void test(
    'an admitted group keeps the window after the first answer ends during authorization, late arrival=' +
      String(late),
    { timeout: 30000 },
    async (t) => {
      const width = 4;
      const f = await multisellerLoopback(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        width,
      );
      const held = batchDeferred<void>();
      const release = batchDeferred<void>();
      let close: (() => Promise<void>) | undefined;
      t.after(async () => {
        held.resolve();
        release.resolve();
        try {
          await close?.();
        } finally {
          await f.close();
        }
      });
      const offers = f.offers[0]!;
      configureBlockEngine(offers);
      const quote = (id: number) => offers.quote(id, { blockWindow: width });
      const first = await quote(2);
      const pending = await Promise.all((late ? [3] : [3, 4, 5]).map(quote));
      const later = await Promise.all((late ? [4, 5] : []).map(quote));
      const blocked = new Set(pending.map(({ offer }) => offer.requestId));
      const pool = createBuyerSessionPool({
        ...f.options,
        meter: blockTestMeter,
        openingSupportsBlocks: true,
        queueWhenFull: true,
        authorizeRequest: async ({ offer }) => {
          if (blocked.delete(offer.requestId)) {
            if (!blocked.size) held.resolve();
            await release.promise;
          }
          return undefined;
        },
      });
      close = pool.close;
      const ask = (q: typeof first) => pool.execute(q, offers.input, t.signal);
      await ask(await quote(1));
      const root = pool.execute(
        first,
        offers.input,
        t.signal,
        () => held.promise,
      );
      const children = Promise.allSettled(pending.map(ask));
      await root;
      assert.equal(
        (await f.options.inspect())[0]?.requestId,
        first.offer.requestId,
      );
      const arrivals = Promise.allSettled(later.map(ask));
      release.resolve();
      for (const result of [...(await children), ...(await arrivals)]) {
        if (result.status === 'rejected') throw result.reason;
        assert.equal(result.value.approval.approvedAtomic, '80');
      }
      assert.equal((await f.options.inspect())[0]?.requestId, null);
      assert.equal(f.a.seller().snapshot().reservedAtomic, '0');
      assert.equal(f.a.seller().snapshot().cumulativeAtomic, '400');
      assert.deepEqual(f.a.calls, ['deposit']);
    },
  );
