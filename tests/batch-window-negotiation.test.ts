import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import {
  blockTestMeter,
  configureBlockEngine,
} from './support/batch-block-product';
import { batchOfferFixture } from './support/batch-iroh-offer';
import { multisellerLoopback } from './support/multiseller-session';

for (const [modern, blocks, width] of [
  [true, true, 2],
  [true, true, 32],
  [true, true, 128],
  [true, true, 500],
  [false, true],
  [false, false],
] as const)
  void test(
    'signed offer selects ' +
      (modern
        ? width === 2
          ? 'window'
          : 'window ' + String(width)
        : blocks
          ? 'sequential'
          : 'whole') +
      ' before deposit and pins the profile',
    async (t) => {
      const f = await multisellerLoopback(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        blocks,
        modern ? width : undefined,
      );
      const protocols: string[] = [];
      const { endpoint } = f.options;
      const pool = createBuyerSessionPool({
        ...f.options,
        openingSupportsBlocks: true,
        recharger: modern
          ? {
              afterAnswer: () => assert.fail('Unexpected recharge'),
              forQuestion: async () => assert.fail('Unexpected recharge'),
              stop: async () => {},
            }
          : undefined,
        meter: blocks
          ? blockTestMeter
          : { ...blockTestMeter, stablePrefix: undefined },
        endpoint: {
          ...endpoint,
          connect: (remote, alpn) => {
            protocols.push(Buffer.from(alpn).toString());
            return endpoint.connect(remote, alpn);
          },
        },
      });
      t.after(async () => {
        await pool.close();
        await f.close();
      });
      const offers = f.offers[0]!;
      configureBlockEngine(offers);
      const quote = await offers.quote(1);
      const trust = {
        owner: f.a.terms.owner,
        nodeId: f.a.terms.sellerNodeId,
        now: f.a.now(),
      };
      if (width === 500)
        await assert.rejects(async () =>
          verifyOfferV2(await offers.quote(4, { blockWindow: 501 }), trust),
        );
      const verified = await verifyOfferV2(quote, trust);
      assert.equal(verified.blockWindow, modern ? width : undefined);
      await assert.rejects(
        verifyOfferV2(
          { ...quote, offer: { ...quote.offer, blockWindow: 3 } },
          trust,
        ),
      );
      assert.equal(
        (await pool.execute(quote, offers.input, t.signal)).approval
          .approvedAtomic,
        '80',
      );
      assert.deepEqual(
        [...new Set(protocols)],
        [
          modern
            ? SESSION_BLOCKS.windowAlpn
            : blocks
              ? SESSION_BLOCKS.alpn
              : BATCH_CHANNEL.alpn,
        ],
      );
      assert.equal(
        (await f.options.inspect())[0]?.stored?.blockWindow,
        modern ? width : undefined,
      );
      const changed = modern
        ? await (
            await batchOfferFixture(f.a.terms, f.a.owner, f.a.now)
          ).quote(2)
        : await offers.quote(2, { blockWindow: 2 });
      assert.equal(
        (await verifyOfferV2(changed, trust)).blockWindow,
        modern ? undefined : 2,
      );
      await assert.rejects(pool.execute(changed, offers.input, t.signal));
      assert.equal(offers.generations(), 1);
      const original = await offers.quote(
        3,
        modern ? { blockWindow: width } : {},
      );
      await pool.execute(original, offers.input, t.signal);
      assert.equal(offers.generations(), 2);
      assert.deepEqual(f.a.calls, ['deposit']);
    },
  );
