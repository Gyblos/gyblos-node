import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  channelAction,
  idleReleaseAllowed,
} from '@gyblos/core/channel-reconcile';
import { CHANNEL_ACTIONS } from '@gyblos/core/constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { NOW, row } from './support/buyer-idle-rows';
import { multisellerLoopback } from './support/multiseller-session';

const prepared = row('prepared', { openingPending: true, cumulative: '0' });
const returned = row('returned', {
  state: SESSION_STATES.CLOSED,
  cumulative: '0',
  openingPending: true,
});
assert.ok(returned.stored);
returned.stored.openingReturned = true;
returned.stored.settled = true;
returned.stored.settlementRefundAtomic = returned.terms.depositAtomic;

for (const [name, entry, action] of [
  [
    'prepared channel closed by seller needs proof',
    prepared,
    CHANNEL_ACTIONS.PROBE,
  ],
  [
    'opening sent but never seen needs absence evidence even after expiry',
    row('absent', { openingPending: true, cumulative: '0', expiresAt: 0 }),
    CHANNEL_ACTIONS.PROBE,
  ],
  [
    'OPENING_RETURNED with a stored refund needs pool credit',
    returned,
    CHANNEL_ACTIONS.CREDIT,
  ],
  [
    'used channel idle-closed by the seller needs a settlement read',
    row('idle'),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'used channel whose last question left the opening marked needs the same read',
    row('marked', { openingPending: true, cumulative: '1' }),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'expired channel is observed before withdrawal',
    row('expired', { expiresAt: NOW }),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'uncertain payment with seller gone stays blocked after expiry',
    row('uncertain', { expiresAt: 0, uncertain: true }),
    CHANNEL_ACTIONS.HOLD,
  ],
  [
    're-keyed or gone seller does not cancel the courtesy window',
    row('gone', { expiresAt: NOW - 1 }),
    CHANNEL_ACTIONS.OBSERVE,
  ],
  [
    'expired after courtesy requires recovery if still unsettled',
    row('late', { expiresAt: 0 }),
    CHANNEL_ACTIONS.RECOVER,
  ],
  [
    'a pending request keeps the journal locked',
    row('held', { requestId: 'request' }),
    CHANNEL_ACTIONS.HOLD,
  ],
  [
    'a recently active channel avoids an RPC read',
    row('warm', { lastActivity: NOW }),
    CHANNEL_ACTIONS.HOLD,
  ],
] as const) {
  void test(name, () => {
    assert.equal(channelAction(entry, NOW), action);
  });
}

void test('uncertain legacy openings allow only proof before or after expiry', () => {
  const opening = {
    legacy: true,
    uncertain: true,
    openingPending: true,
    cumulative: '0',
  };
  for (const now of [NOW, Number.MAX_SAFE_INTEGER]) {
    assert.equal(
      channelAction(row('legacy', opening), now),
      CHANNEL_ACTIONS.PROBE,
    );
    for (const change of [
      { requestId: 'held' },
      { pending: true },
      { legacy: false },
      { cumulative: '1' },
      { reserved: '1' },
      { openingPending: false },
      { state: SESSION_STATES.CLOSING },
    ]) {
      const entry = row('blocked', { ...opening, ...change });
      assert.equal(channelAction(entry, now), CHANNEL_ACTIONS.HOLD);
      assert.equal(idleReleaseAllowed(entry, now), false);
    }
  }
});

void test('opening passes cap work, rotate sellers and back off an unproven generation', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const entries = Array.from({ length: 6 }, (_, i) =>
    row(String(i), { openingPending: true, cumulative: '0' }),
  );
  const checked: string[] = [];
  let now = NOW;
  const buyer = createBuyerSessionPool({
    ...f.options,
    now: () => now,
    inspect: async () => entries,
    probeOpening: async (entry) => {
      checked.push(entry.terms.sellerNodeId);
      return false;
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.returnExpired(signal);
  assert.deepEqual(checked, ['0', '1', '2', '3']);
  now += BATCH_SESSION_DEFAULTS.expiredCheckMs;
  await buyer.returnExpired(signal);
  assert.deepEqual(checked, ['0', '1', '2', '3', '4', '5']);
  now += BATCH_SESSION_DEFAULTS.expiredCheckMs;
  await buyer.returnExpired(signal);
  assert.deepEqual(checked.slice(6), ['0', '1', '2', '3']);
});

void test('an idle seller close is credited before expiry without contacting the seller again', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool(f.options);
  t.after(buyer.close);
  const signal = new AbortController().signal;
  const offer = f.offers[0]!;
  await buyer.execute(await offer.quote(1), offer.input, signal);
  const [row] = await inspectBatchPool(f.paths);
  assert.ok(row?.stored);
  f.a.time(f.a.now() + BATCH_SESSION_DEFAULTS.idleMs);
  assert.ok(f.a.now() < row.terms.expiresAt);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const [after] = await inspectBatchPool(f.paths);
  assert.equal(after?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(
    after.refundedAtomic,
    String(
      BigInt(row.terms.depositAtomic) -
        BigInt(row.stored.snapshot.cumulativeAtomic),
    ),
  );
});

void test('an idle deposit probe cannot turn into a withdrawal if the row changes while taking the lock', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let reads = 0;
  let withdrawals = 0;
  const buyer = createBuyerSessionPool({
    ...f.options,
    now: () => NOW,
    inspect: async () => [
      row('other', {
        openingPending: ++reads === 1,
        state: reads === 1 ? SESSION_STATES.OPEN : SESSION_STATES.CLOSING,
      }),
    ],
    withdrawExpired: async () => {
      withdrawals++;
      return undefined;
    },
  });
  t.after(buyer.close);
  await buyer.returnExpired(new AbortController().signal);
  assert.equal(withdrawals, 0);
});

void test('withdrawal failures back off for the same channel and a new generation gets its own attempt', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let channelId = 'old';
  const withdrawals: string[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    now: () => NOW,
    inspect: async () => [
      row('other', { channelId, state: SESSION_STATES.CLOSING }),
    ],
    withdrawExpired: async () => {
      withdrawals.push(channelId);
      throw new Error('synthetic');
    },
  });
  t.after(buyer.close);
  const signal = new AbortController().signal;
  await buyer.returnExpired(signal);
  await buyer.returnExpired(signal);
  channelId = 'new';
  await buyer.returnExpired(signal);
  assert.deepEqual(withdrawals, ['old', 'new']);
});

void test('a low balance probes pending openings and refreshes spendable funds before freeing idle channels', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const pool = await f.options.pool();
  const calls: string[] = [];
  const buyer = createBuyerSessionPool({
    ...f.options,
    inspect: async () => [...(await f.options.inspect()), prepared],
    pool: async () => ({
      ...pool,
      spendableBalance: async () => {
        calls.push('balance');
        return calls.length === 1 ? '0' : f.options.policy.depositAtomic;
      },
    }),
    probeOpening: async (entry) => {
      calls.push(entry.terms.sellerNodeId);
      return true;
    },
  });
  t.after(buyer.close);
  const offer = f.offers[0]!;
  await buyer.execute(
    await offer.quote(1),
    offer.input,
    new AbortController().signal,
  );
  assert.deepEqual(calls, ['balance', 'prepared', 'balance', 'balance']);
});

void test('only a seller review may release the exact settled return of an abandoned opening', () => {
  const stored = returned.stored!;
  const blocked = {
    ...returned,
    uncertain: true,
    requestId: 'intent',
    stored: { ...stored, archivedProof: true as const },
  };
  const review = { seller: blocked.terms.sellerNodeId };
  assert.equal(channelAction(blocked, NOW, review), CHANNEL_ACTIONS.CREDIT);
  assert.equal(channelAction(blocked, NOW, {}), CHANNEL_ACTIONS.HOLD);
  assert.equal(channelAction(blocked, NOW), CHANNEL_ACTIONS.HOLD);
  const recharged = String(BigInt(blocked.terms.depositAtomic) + 800n);
  for (const refundedAtomic of ['0', recharged])
    assert.equal(
      channelAction(
        {
          ...blocked,
          refundedAtomic,
          stored: { ...blocked.stored, settlementRefundAtomic: recharged },
        },
        NOW,
        review,
      ),
      CHANNEL_ACTIONS.CREDIT,
    );
  for (const patch of [
    { openingReturned: undefined },
    { settled: undefined },
    { archivedProof: undefined },
    { settlementRefundAtomic: '1' },
    { pending: true },
    { recoverable: true },
    { snapshot: { ...stored.snapshot, cumulativeAtomic: '1' } },
    { snapshot: { ...stored.snapshot, reservedAtomic: '1' } },
  ]) {
    assert.equal(
      channelAction(
        { ...blocked, stored: { ...blocked.stored, ...patch } },
        NOW,
        review,
      ),
      CHANNEL_ACTIONS.HOLD,
    );
  }
});

void test('only Billing can observe the matching approved request and retry its verified credit', () => {
  const entry = row('interrupted', {
    uncertain: true,
    requestId: 'a',
    pending: true,
    recoverable: true,
  });
  assert.ok(entry.stored);
  entry.stored.approvedRequestId = 'b';
  assert.equal(channelAction(entry, NOW, {}), CHANNEL_ACTIONS.HOLD);
  entry.stored.approvedRequestId = 'a';
  assert.equal(channelAction(entry, NOW), CHANNEL_ACTIONS.HOLD);
  assert.equal(
    channelAction(entry, NOW, { seller: 'interrupted' }),
    CHANNEL_ACTIONS.HOLD,
  );
  assert.equal(channelAction(entry, NOW, {}), CHANNEL_ACTIONS.OBSERVE);
  entry.stored.snapshot.state = SESSION_STATES.CLOSED;
  assert.equal(channelAction(entry, NOW, {}), CHANNEL_ACTIONS.HOLD);
  entry.stored.settled = true;
  assert.equal(channelAction(entry, NOW, {}), CHANNEL_ACTIONS.CREDIT);
});

void test('uncertain close waits for expiry and courtesy, never from manual review', () => {
  const entry = row('offline', {
    expiresAt: NOW,
    uncertain: true,
    requestId: 'held',
    pending: true,
    reserved: '100',
  });
  assert.ok(entry.stored);
  const due = NOW + BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs;
  assert.equal(channelAction(entry, due), CHANNEL_ACTIONS.HOLD);
  const stored = { ...entry.stored, pendingRequestId: 'held' };
  assert.equal(
    channelAction({ ...entry, stored, requestId: 'different' }, due),
    CHANNEL_ACTIONS.HOLD,
  );
  entry.stored = stored;
  assert.equal(channelAction(entry, due - 1), CHANNEL_ACTIONS.HOLD);
  assert.equal(channelAction(entry, due, {}), CHANNEL_ACTIONS.HOLD);
  assert.equal(
    channelAction(entry, due, { seller: 'offline' }),
    CHANNEL_ACTIONS.HOLD,
  );
  assert.equal(idleReleaseAllowed(entry, due), false);
  assert.equal(channelAction(entry, due), CHANNEL_ACTIONS.RECOVER);
  assert.ok(entry.stored);
  entry.stored.snapshot.state = SESSION_STATES.CLOSING;
  assert.equal(channelAction(entry, due), CHANNEL_ACTIONS.RECOVER);
  entry.stored.snapshot.state = SESSION_STATES.CLOSED;
  assert.equal(channelAction(entry, due), CHANNEL_ACTIONS.HOLD);
  entry.stored.settled = true;
  entry.stored.settlementRefundAtomic = '1000000';
  assert.equal(channelAction(entry, due), CHANNEL_ACTIONS.CREDIT);
});

void test('a request an unused channel does not hold is released, never one still pending there or one on a used channel', () => {
  const entry = row('abandoned', { uncertain: true, requestId: 'a' });
  assert.ok(entry.stored);
  entry.stored.snapshot.cumulativeAtomic = '0';
  for (const review of [undefined, {}, { seller: 'abandoned' }]) {
    assert.equal(channelAction(entry, NOW, review), CHANNEL_ACTIONS.RELEASE);
    for (const change of [
      { pending: true, pendingRequestId: 'a' },
      { snapshot: { ...entry.stored.snapshot, state: SESSION_STATES.OPENING } },
      { snapshot: { ...entry.stored.snapshot, cumulativeAtomic: '1' } },
    ])
      assert.equal(
        channelAction(
          { ...entry, stored: { ...entry.stored, ...change } },
          NOW,
          review,
        ),
        CHANNEL_ACTIONS.HOLD,
      );
  }
  const opening = { ...entry.stored, openingPending: true };
  assert.equal(
    channelAction({ ...entry, stored: opening }, NOW),
    CHANNEL_ACTIONS.RELEASE,
  );
});
