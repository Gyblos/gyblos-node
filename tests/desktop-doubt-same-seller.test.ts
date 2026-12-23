import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import {
  finalizedRequestCharge,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';

import { policy } from './support/desktop-paid-chat';
import { multisellerLoopback } from './support/multiseller-session';

const WAIT_MS = 30_000;

void test('a cut question that was never charged clears after the same seller answers another', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(fixture.close);
  const [first] = fixture.offers;
  assert.ok(first);
  const { sellerNodeId, buyer: payer, network, mint } = fixture.a.terms;
  const before = createBuyerSessionPool(fixture.options);
  await before.execute(await first.quote(1), first.input, t.signal);
  await before.close();
  const row = async () =>
    (await inspectBatchPool(fixture.paths)).find(
      (entry) => entry.terms.sellerNodeId === sellerNodeId,
    );
  const { requestId, requestDigest, maxAtomic } = (await first.quote(2)).offer;
  const pool = await fixture.options.pool();
  await pool.begin(sellerNodeId, requestId);
  const stored = await row();
  assert.ok(stored);
  const backend = await pool.backend(sellerNodeId);
  const channel = await backend.create(stored.terms);
  const { channelId, cumulativeAtomic } = channel.snapshot();
  await channel.begin({ requestId, requestDigest, maxAtomic });
  await channel.dispose();
  await pool.dispose();

  const opening = desktopOpening({ GYBLOS_HOME: fixture.a.root });
  let saved: string | undefined;
  const budget = new X402Budget(
    {
      read: async () => saved,
      write: async (text) => {
        saved = text;
      },
    },
    opening,
  );
  const chat = { ...policy, payer, network, mint };
  const intent = randomUUID();
  await budget.reserve('cut', chat, intent);
  await opening.consume(intent, {
    channelId,
    sellerNodeId,
    requestId,
    baseAtomic: cumulativeAtomic,
  });
  await budget.recoverOpening();
  const review = () =>
    budget.review((ref, allowed) =>
      finalizedRequestCharge(
        batchPoolChannelPaths(fixture.paths, sellerNodeId),
        'http://127.0.0.1:9',
        ref,
        allowed,
        t.signal,
        fixture.paths,
      ),
    );
  assert.equal(await review(), false);

  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  await buyer.execute(
    await first.quote(3),
    first.input,
    AbortSignal.timeout(WAIT_MS),
  );
  for (let left = 100; (await row())?.uncertain; left--) {
    assert.ok(left > 0, 'the buyer still doubts');
    await delay(50);
  }
  assert.equal(first.generations(), 2);
  assert.equal(await review(), true);
  const summary = await budget.summary();
  assert.equal(summary.uncertain, undefined);
  assert.equal(summary.spentAtomic, '0');
});
