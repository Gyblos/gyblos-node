import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchLoopback } from './support/batch-loopback';
import { multisellerLoopback } from './support/multiseller-session';

const LIFETIME_MS = 1_000;
const REQUEST_ID = 'e'.repeat(32);

function stopAt(
  { a }: Awaited<ReturnType<typeof multisellerLoopback>>,
  step: 'hints' | 'signTransactions',
) {
  const { hints, payer } = a.buyerOptions;
  const stop = new AbortController();
  const reached = (current: typeof step) => {
    if (current === step) stop.abort();
  };
  Object.assign(a.buyerOptions, {
    hints: async () => {
      reached('hints');
      return hints();
    },
    payer: {
      ...payer,
      signTransactions: async (
        ...args: Parameters<typeof payer.signTransactions>
      ) => {
        reached('signTransactions');
        return payer.signTransactions(...args);
      },
    },
  });
  return stop.signal;
}

for (const { stopped, checkpoints } of [
  { stopped: 'before its opening data', checkpoints: undefined },
  { stopped: 'with its opening data', checkpoints: [] },
  {
    stopped: 'with a signed deposit it never recorded',
    checkpoints: ['gyblos:opening:transaction', 'gyblos:opening:voucher'],
  },
])
  void test(
    `a seller whose preparation stopped ${stopped} is paid on new terms once those terms expired`,
    { timeout: 60_000 },
    async (t) => {
      const fixture = await multisellerLoopback(null);
      t.after(fixture.close);
      const { a, paths, options } = fixture;
      const [offer] = fixture.offers;
      assert.ok(offer);
      const terms = { ...a.terms, expiresAt: a.now() + LIFETIME_MS };
      const child = batchPoolChannelPaths(paths, terms.sellerNodeId);
      const pool = await options.pool();
      await pool.allocate(terms);
      await pool.begin(terms.sellerNodeId, REQUEST_ID);
      if (checkpoints) {
        let now = a.now();
        const { hints, payer } = a.buyerOptions;
        const channel = await createBatchBuyer({
          ...a.buyerOptions,
          terms,
          paths: child,
          now: () => now,
          hints: async () => {
            if (checkpoints.length === 0) now = terms.expiresAt;
            return hints();
          },
          payer: {
            ...payer,
            signMessages: async () => assert.fail('stopped before the voucher'),
          },
        });
        await assert.rejects(channel.open());
        await channel.dispose();
        const journal = JSON.parse(await readFile(child.state, 'utf8'));
        assert.notEqual(journal.hints, null);
        assert.equal(journal.opening, null);
        assert.deepEqual(Object.keys(journal.pending), checkpoints);
      }
      assert.equal(await pool.resolve(terms.sellerNodeId), true);
      await pool.dispose();

      for (const rig of fixture.rigs) rig.time(terms.expiresAt);
      const buyer = createBuyerSessionPool({
        ...options,
        policy: {
          ...options.policy,
          lifetimeMs: options.policy.lifetimeMs - LIFETIME_MS,
        },
      });
      t.after(buyer.close);
      await buyer.execute(await offer.quote(1), offer.input, t.signal);
      const [row] = await inspectBatchPool(paths);
      assert.deepEqual(row?.terms, a.terms);
      assert.equal(row?.stored?.snapshot.state, SESSION_STATES.OPEN);
      assert.deepEqual(a.calls, ['deposit']);
    },
  );

for (const { stopped, step } of [
  { stopped: 'while it asks for its opening data', step: 'hints' },
  { stopped: 'while its deposit is signed', step: 'signTransactions' },
] as const)
  void test(
    `a buyer that keeps running pays a seller whose preparation stopped ${stopped} once those terms expired`,
    { timeout: 60_000 },
    async (t) => {
      const fixture = await multisellerLoopback(null);
      t.after(fixture.close);
      const { a, paths, options } = fixture;
      const [offer] = fixture.offers;
      assert.ok(offer);
      const lapses = a.now() + BATCH_SESSION_DEFAULTS.minLifetimeMs;
      const policy = {
        ...options.policy,
        lifetimeMs: BATCH_SESSION_DEFAULTS.minLifetimeMs,
      };
      const terms = { ...a.terms, expiresAt: lapses };
      const first = await batchLoopback(
        createSellerBatchSession({
          session: a.seller(),
          terms,
          offers: () => [offer.live],
          now: a.now,
        }),
        terms,
      );
      t.after(first.close);
      const stop = stopAt(fixture, step);
      const buyer = createBuyerSessionPool({
        ...options,
        policy,
        endpoint: {
          id: options.endpoint.id,
          connect: (...args) =>
            (a.now() < lapses ? first : options).endpoint.connect(...args),
        },
      });
      t.after(buyer.close);
      await assert.rejects(
        buyer.execute(await offer.quote(1), offer.input, stop),
      );
      assert.equal(stop.aborted, true);
      const [left] = await inspectBatchPool(paths);
      assert.equal(left?.stored?.empty, true);
      assert.deepEqual(left.terms, terms);

      for (const rig of fixture.rigs) rig.time(lapses);
      policy.lifetimeMs = a.terms.expiresAt - lapses;
      await buyer.execute(await offer.quote(2), offer.input, t.signal);
      const [row] = await inspectBatchPool(paths);
      assert.deepEqual(row?.terms, a.terms);
      assert.equal(row?.stored?.snapshot.state, SESSION_STATES.OPEN);
      assert.deepEqual(a.calls, ['deposit']);
    },
  );

void test(
  'a buyer that keeps running pays a seller on the terms of its stopped preparation until those terms expire',
  { timeout: 60_000 },
  async (t) => {
    const fixture = await multisellerLoopback(null);
    t.after(fixture.close);
    const { a, paths, options } = fixture;
    const [offer] = fixture.offers;
    assert.ok(offer);
    const stop = stopAt(fixture, 'hints');
    const buyer = createBuyerSessionPool(options);
    t.after(buyer.close);
    await assert.rejects(
      buyer.execute(await offer.quote(1), offer.input, stop),
    );
    assert.equal(stop.aborted, true);
    const [left] = await inspectBatchPool(paths);
    assert.equal(left?.stored?.empty, true);

    for (const rig of fixture.rigs) rig.time(a.now() + LIFETIME_MS);
    await buyer.execute(await offer.quote(2), offer.input, t.signal);
    const [row] = await inspectBatchPool(paths);
    assert.deepEqual(row?.terms, a.terms);
    assert.equal(row?.stored?.snapshot.state, SESSION_STATES.OPEN);
    assert.deepEqual(a.calls, ['deposit']);
  },
);
