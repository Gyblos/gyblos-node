import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { quietOccupants } from './support/quiet-occupants';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const CLOSES_PER_HOUR = 16;

void test('a full seller closes the channel that has been quiet the longest and then admits the new buyer', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 12 * MINUTE_MS, signedAtomic: '1' },
    { quietMs: 40 * MINUTE_MS, signedAtomic: '9000' },
    { quietMs: 25 * MINUTE_MS, signedAtomic: '0' },
  ]);
  assert.equal(await seller.newcomer(), false, 'it waits as it does today');
  assert.deepEqual(seller.closed, [1]);
  assert.equal(await seller.newcomer(), true);
  assert.deepEqual(seller.closed, [1]);
});

void test('the smallest signed total decides only between channels that are equally quiet', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 20 * MINUTE_MS, signedAtomic: '1000' },
    { quietMs: 20 * MINUTE_MS, signedAtomic: '900' },
    { quietMs: 20 * MINUTE_MS - 1, signedAtomic: '1' },
  ]);
  await seller.newcomer();
  assert.deepEqual(seller.closed, [1]);
});

void test('a seller closes nothing while it has a free place', async (t) => {
  const seller = await quietOccupants(t, [{ quietMs: HOUR_MS }], 2);
  assert.equal(await seller.newcomer(), true);
  assert.deepEqual(seller.closed, []);
});

void test('a channel used less than ten minutes ago, with work in progress or already closing keeps its place', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 10 * MINUTE_MS - 1 },
    { quietMs: HOUR_MS, pending: true },
    { quietMs: HOUR_MS, state: SESSION_STATES.CLOSING },
    { quietMs: HOUR_MS, state: SESSION_STATES.OPENING },
  ]);
  assert.equal(await seller.newcomer(), false);
  assert.deepEqual(seller.closed, []);
  seller.advance(1);
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0]);
});

void test('a full seller closes one quiet channel at a time', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 40 * MINUTE_MS },
    { quietMs: 30 * MINUTE_MS },
  ]);
  const finish = batchDeferred<void>();
  t.after(() => finish.resolve());
  seller.whileClosing(() => finish.promise);
  for (let poll = 0; poll < 5; poll++)
    assert.equal(await seller.newcomer(), false);
  assert.deepEqual(seller.closed, [0]);
  finish.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await seller.newcomer(), true);
  assert.deepEqual(seller.closed, [0]);
});

void test('a new buyer that read the places before a close ended does not cost a second channel', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 40 * MINUTE_MS },
    { quietMs: 30 * MINUTE_MS },
  ]);
  const landing = batchDeferred<void>();
  seller.whileClosing(() => landing.promise);
  assert.equal(await seller.newcomer(), false);
  seller.onceRead(async () => {
    landing.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(await seller.newcomer(), false);
  assert.deepEqual(seller.closed, [0]);
  assert.equal(await seller.newcomer(), true);
});

void test('a place that frees itself after the places were read costs no channel', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 40 * MINUTE_MS },
    { quietMs: MINUTE_MS },
  ]);
  seller.onceRead(async () => seller.leaves(1));
  assert.equal(await seller.newcomer(), false);
  assert.deepEqual(seller.closed, []);
  assert.equal(await seller.newcomer(), true);
});

void test('the time of a close counts from its start, not from the request of the new buyer', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 40 * MINUTE_MS },
    { quietMs: 30 * MINUTE_MS },
  ]);
  const { closeMs } = BATCH_SESSION_DEFAULTS;
  const lock = batchDeferred<void>();
  seller.whileLocked(() => lock.promise);
  seller.whileClosing(() => new Promise(() => {}));
  await seller.newcomer();
  seller.advance(closeMs - 1);
  lock.resolve();
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0]);
  seller.advance(closeMs - 1);
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0]);
  seller.advance(1);
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0, 1]);
});

void test('a request that waited too long for a channel starts no close beside the next one', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 40 * MINUTE_MS },
    { quietMs: 30 * MINUTE_MS },
  ]);
  const lock = batchDeferred<void>();
  seller.whileLocked(() => lock.promise);
  seller.whileClosing(() => new Promise(() => {}));
  await seller.newcomer();
  seller.advance(BATCH_SESSION_DEFAULTS.closeMs);
  await seller.newcomer();
  lock.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seller.closed, [0]);
});

void test('a close that does not finish holds the next one back, and its channel is not tried again', async (t) => {
  const seller = await quietOccupants(t, [
    { quietMs: 40 * MINUTE_MS },
    { quietMs: 30 * MINUTE_MS },
  ]);
  seller.whileClosing(async () => {
    throw new Error('Synthetic RPC outage');
  });
  await seller.newcomer();
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0]);
  seller.advance(BATCH_SESSION_DEFAULTS.closeMs);
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0, 1]);
  seller.advance(BATCH_SESSION_DEFAULTS.closeMs);
  await seller.newcomer();
  assert.deepEqual(seller.closed, [0, 1]);
});

for (const replaced of [false, true])
  void test(`a close that ends later than its own check lets the next one start, ${replaced ? 'also when that buyer is already back' : 'with its channel still listed'}`, async (t) => {
    const seller = await quietOccupants(
      t,
      [
        { quietMs: 40 * MINUTE_MS },
        { quietMs: 30 * MINUTE_MS },
        { quietMs: 0, state: SESSION_STATES.CLOSED },
      ],
      2,
    );
    seller.whileClosing(async () => {
      throw new Error('Synthetic close that is not final yet');
    });
    await seller.newcomer();
    await seller.newcomer();
    assert.deepEqual(seller.closed, [0]);
    seller.leaves(0);
    seller.refill(replaced ? 0 : 2, 0);
    assert.equal(await seller.newcomer(), false);
    assert.deepEqual(seller.closed, [0, 1]);
  });

void test('a seller closes a limited number of channels in an hour', async (t) => {
  const seller = await quietOccupants(t, [{ quietMs: 20 * MINUTE_MS }]);
  for (let round = 0; round < CLOSES_PER_HOUR + 5; round++) {
    await seller.newcomer((round + 100).toString(16).padStart(64, '0'));
    if (seller.closed.length > round) seller.refill(0, 20 * MINUTE_MS);
    seller.advance(1);
  }
  assert.equal(seller.closed.length, CLOSES_PER_HOUR);
  assert.equal(await seller.newcomer(), false, 'full, as before');
  seller.advance(HOUR_MS - (CLOSES_PER_HOUR + 5) - 1);
  await seller.newcomer();
  assert.equal(seller.closed.length, CLOSES_PER_HOUR);
  seller.advance(1);
  await seller.newcomer();
  assert.equal(seller.closed.length, CLOSES_PER_HOUR + 1);
});
