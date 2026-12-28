import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { getTransactionDecoder } from '@solana/kit';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  inspectBatchPool,
  type createBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  BatchChannelError,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  OPENING_STATUS,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';
import { SYNTHETIC_SIGNATURE } from './support/unsent-opening';

const PROOFS = [
  [OPENING_STATUS.ABSENT, 'failed', SESSION_CODES.OPENING_ABSENT],
  [
    OPENING_STATUS.FEE_PAYER_RENT,
    OPENING_STATUS.FEE_PAYER_RENT,
    SESSION_CODES.FEE_PAYER_RENT,
  ],
  [OPENING_STATUS.ABSENT, 'failed', PAID_EXECUTION_CODES.CANCELLED],
] as const;

type BatchStore = Parameters<
  NonNullable<Parameters<typeof createBatchBuyer>[0]['openingStatus']>
>[0];

async function recordUnopened(store: BatchStore, reason: string) {
  const { opening, channelId } = store.read();
  assert.ok(opening);
  const { messageBytes } = getTransactionDecoder().decode(
    Buffer.from(opening.deposit.transaction, 'base64'),
  );
  const proof = {
    channelId,
    messageDigest: createHash('sha256')
      .update(Uint8Array.from(messageBytes))
      .digest('hex'),
    signature: SYNTHETIC_SIGNATURE,
    slot: '1',
    reason,
  };
  await store.update((record) => {
    record.pending['gyblos:opening:absent'] = JSON.stringify(proof);
  });
}

for (const [status, reason, code] of PROOFS)
  for (const how of ['prepared for a chosen seller', 'of a question'] as const)
    void test(`after a channel ${how} is proven never created and ends as ${code}, the next question replaces it without a restart`, async (t) => {
      const fixture = await multisellerLoopback(null, '10000');
      t.after(fixture.close);
      const { now } = fixture.a.buyerOptions;
      const stop = new AbortController();
      let aheadMs = 0;
      Object.assign(fixture.a.buyerOptions, {
        now: () => now() + aheadMs,
        openingStatus: async (store: BatchStore) => {
          await recordUnopened(store, reason);
          if (code === PAID_EXECUTION_CODES.CANCELLED) stop.abort();
          return status;
        },
      });
      const service = fixture.services[0]!;
      const { exchange } = service;
      t.mock.method(
        service,
        'exchange',
        async (...args: Parameters<typeof exchange>) => {
          if (args[0].method === BATCH_METHODS.OPEN)
            throw new BatchChannelError(PAID_EXECUTION_CODES.EXPIRED);
          return exchange(...args);
        },
      );
      const buyer = createBuyerSessionPool({
        ...fixture.options,
        now: () => fixture.options.now() + aheadMs,
      });
      t.after(buyer.close);
      const offer = fixture.offers[0]!;
      const first = await offer.quote(1);
      await assert.rejects(
        how === 'of a question'
          ? buyer.execute(first, offer.input, stop.signal)
          : buyer.prepare(first, stop.signal),
        { code },
      );
      const [left] = await inspectBatchPool(fixture.paths);
      assert.equal(left?.stored?.notCreated, true);
      assert.deepEqual(fixture.a.calls, []);

      aheadMs = 1000;
      await assert.rejects(
        buyer.execute(await offer.quote(2), offer.input, t.signal),
        { code: SESSION_CODES.UNAVAILABLE },
      );
      const [next] = await inspectBatchPool(fixture.paths);
      assert.ok(next?.stored);
      assert.equal(next.stored.notCreated, undefined);
      assert.ok(next.terms.expiresAt > left.terms.expiresAt);
    });
