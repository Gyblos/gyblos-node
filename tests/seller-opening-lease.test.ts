import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';

import {
  createBatchBuyer,
  OPENING_RELEASE_FAILED,
} from '@gyblos/payments-upto/batch-session';

import { openingFor } from '../packages/payments-upto/src/batch-session-checks';
import { initialRecord } from '../packages/payments-upto/src/batch-session-common';
import {
  withOpeningLease,
  type OpeningLease,
} from '../packages/payments-upto/src/batch-session-opening-release';
import {
  openBatchStore,
  type BatchStore,
} from '../packages/payments-upto/src/batch-session-store';
import type { BatchRecord } from '../packages/payments-upto/src/batch-session-types';
import { sessionRig } from './support/batch-session';

type Rig = Awaited<ReturnType<typeof sessionRig>>;

async function captured(rig: Rig) {
  await rig.buyer.dispose();
  await rig.seller().dispose();
  const buyer = await createBatchBuyer(rig.buyerOptions);
  const opening = openingFor(JSON.parse(await buyer.open()), rig.terms);
  await buyer.dispose();
  const store = await openBatchStore(
    { terms: rig.terms, paths: rig.sellerOptions.paths, now: rig.now },
    initialRecord(rig.terms, rig.now()),
  );
  return { opening, store };
}

function counted(store: BatchStore) {
  let writes = 0;
  return {
    store: {
      ...store,
      update: (change: (state: BatchRecord) => void) => {
        writes++;
        return store.update(change);
      },
    },
    writes: () => writes,
  };
}

void test('a send that leaves without proving its deposit releases the stored opening once', async (t) => {
  const rig = await sessionRig();
  const { opening, store } = await captured(rig);
  const countedStore = counted(store);
  t.after(store.dispose);
  let lease: OpeningLease | undefined;
  const failure = new Error('synthetic send failure');
  await assert.rejects(
    withOpeningLease(countedStore.store, opening, async (held) => {
      lease = held;
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  assert.equal(countedStore.writes(), 2, 'stored the opening and released it');
  const released = store.read();
  assert.equal(released.released, true);
  assert.equal(released.opening, null);
  assert.equal(released.channelId, '');
  await lease!.release(failure);
  assert.equal(countedStore.writes(), 2, 'a second release writes nothing');
});

void test('a send whose deposit is proven is never released, even when it then fails', async (t) => {
  const rig = await sessionRig();
  const { opening, store } = await captured(rig);
  t.after(store.dispose);
  const failure = new Error('synthetic commit failure');
  await assert.rejects(
    withOpeningLease(store, opening, async (leased) => {
      leased.depositProven(true);
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  const kept = store.read();
  assert.equal(kept.released, undefined);
  assert.notEqual(kept.opening, null);
});

void test('a release refused while its settlement may still run is final', async (t) => {
  const rig = await sessionRig();
  const { opening, store } = await captured(rig);
  t.after(store.dispose);
  let lease: OpeningLease | undefined;
  let settle = () => {};
  let settlement: Promise<void> | undefined;
  const attempt = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const failure = new Error('synthetic settlement timeout');
  await assert.rejects(
    withOpeningLease(store, opening, async (held) => {
      lease = held;
      settlement = held.settle(attempt);
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  settle();
  await settlement;
  await lease!.release(failure);
  const kept = store.read();
  assert.equal(kept.released, undefined);
  assert.notEqual(kept.opening, null);
});

void test('a settlement an earlier attempt left running keeps a later lease from releasing', async (t) => {
  const rig = await sessionRig();
  const { opening, store } = await captured(rig);
  t.after(store.dispose);
  const failure = new Error('synthetic send failure');
  let first: OpeningLease | undefined;
  await assert.rejects(
    withOpeningLease(store, opening, async (held) => {
      first = held;
      void held.settle(new Promise<never>(() => {}));
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  let second: OpeningLease | undefined;
  await assert.rejects(
    withOpeningLease(store, opening, async (held) => {
      second = held;
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  await second!.release(failure);
  const kept = store.read();
  assert.equal(kept.released, undefined);
  assert.notEqual(kept.opening, null);
  await first!.release(failure);
});

void test('a release the store cannot write keeps the send failure and marks it', async (t) => {
  const rig = await sessionRig();
  const { opening, store } = await captured(rig);
  const directory = dirname(rig.sellerOptions.paths.state);
  t.after(async () => {
    await chmod(directory, 0o700);
    await store.dispose();
  });
  const failure = new Error('synthetic send failure');
  await assert.rejects(
    withOpeningLease(store, opening, async () => {
      await chmod(directory, 0o500);
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  assert.equal(
    Object.getOwnPropertyDescriptor(failure, OPENING_RELEASE_FAILED)?.value,
    true,
  );
  const kept = store.read();
  assert.equal(kept.released, undefined);
  assert.notEqual(kept.opening, null);
});
