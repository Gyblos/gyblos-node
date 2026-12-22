import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET, MAINNET } from '@gyblos/config/network';
import {
  createBuyerFundingReads,
  createSharedBalance,
  withSharedBalance,
} from '@gyblos/desktop/buyer-funding-reads';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';

const funding = (patch: Partial<BuyerFunding> = {}): BuyerFunding => ({
  network: MAINNET,
  payer: 'payer-a',
  balanceAtomic: '990000',
  faucetAvailable: false,
  channelRemainingAtomic: null,
  solLamports: '5000',
  ...patch,
});

void test('a read that is still current settles to its own funding', async () => {
  const reads = createBuyerFundingReads<string | null>();
  const read = reads.start('payer-a', undefined, () => Promise.resolve('own'));
  assert.equal(reads.isCurrent(read), true);
  assert.equal(await read.funding, 'own');
});

void test('a read superseded by a refresh settles to the newest read for the same payer and offer', async () => {
  const reads = createBuyerFundingReads<string | null>();
  const first = reads.start('payer-a', 'offer-1', () =>
    Promise.resolve('before refresh'),
  );
  reads.cancel();
  reads.start('payer-a', 'offer-1', () => Promise.resolve('after refresh'));
  assert.equal(reads.isCurrent(first), false);
  assert.equal(
    await reads.newestFor('payer-a', 'offer-1')?.funding,
    'after refresh',
  );
});

void test('a superseded read finds no newest read for another payer or offer', () => {
  const reads = createBuyerFundingReads<string | null>();
  reads.start('payer-a', undefined, () => Promise.resolve('a'));
  reads.start('payer-b', undefined, () => Promise.resolve('b'));
  assert.equal(reads.newestFor('payer-a', undefined), undefined);
  assert.equal(reads.newestFor('payer-b', 'offer-1'), undefined);
});

void test('cancelling supersedes the in-flight read and leaves no newest read to settle to', () => {
  const reads = createBuyerFundingReads<string | null>();
  const read = reads.start('payer-a', undefined, () => Promise.resolve('a'));
  reads.cancel();
  assert.equal(reads.isCurrent(read), false);
  assert.equal(reads.newestFor('payer-a', undefined), undefined);
});

void test('no read exists before the first start', () => {
  const reads = createBuyerFundingReads<string | null>();
  assert.equal(reads.newestFor(undefined, undefined), undefined);
});

void test('a newer balance read by one screen replaces the older balance another screen shows', () => {
  const shared = createSharedBalance();
  const statusBar = shared.begin();
  const old = funding();
  shared.publish(statusBar, old);
  const billing = shared.begin();
  shared.publish(billing, funding({ balanceAtomic: '0', solLamports: '4000' }));
  const shown = withSharedBalance(old, statusBar, shared.newest());
  assert.equal(shown?.balanceAtomic, '0');
  assert.equal(shown?.solLamports, '4000');
});

void test('a slow read that started earlier never replaces a balance read later', () => {
  const shared = createSharedBalance();
  const slow = shared.begin();
  const fast = shared.begin();
  const current = funding({ balanceAtomic: '0' });
  shared.publish(fast, current);
  shared.publish(slow, funding());
  assert.equal(shared.newest()?.funding.balanceAtomic, '0');
  assert.equal(
    withSharedBalance(funding(), slow, shared.newest())?.balanceAtomic,
    '0',
  );
  assert.equal(withSharedBalance(current, fast, shared.newest()), current);
});

void test('a balance is shared only for the same wallet on the same network and keeps the seller facts of its own read', () => {
  const shared = createSharedBalance();
  const order = shared.begin();
  const own = funding({ channelId: 'channel', channelRemainingAtomic: '7' });
  shared.publish(shared.begin(), funding({ balanceAtomic: '1' }));
  assert.deepEqual(withSharedBalance(own, order, shared.newest()), {
    ...own,
    balanceAtomic: '1',
  });
  for (const other of [{ payer: 'payer-b' }, { network: DEVNET }] as const) {
    shared.publish(shared.begin(), funding({ ...other, balanceAtomic: '2' }));
    assert.equal(withSharedBalance(own, order, shared.newest()), own);
  }
  assert.equal(withSharedBalance(null, order, shared.newest()), null);
});

void test('a newer read that could not get the balance is shared with the last known amount', () => {
  const shared = createSharedBalance();
  const order = shared.begin();
  shared.publish(
    shared.begin(),
    funding({ balanceAtomic: null, lastBalanceAtomic: '990000' }),
  );
  const shown = withSharedBalance(funding(), order, shared.newest());
  assert.equal(shown?.balanceAtomic, null);
  assert.equal(shown?.lastBalanceAtomic, '990000');
});

void test('screens hear about a shared balance until they unsubscribe', () => {
  const shared = createSharedBalance();
  let heard = 0;
  const stop = shared.subscribe(() => {
    heard += 1;
  });
  const slow = shared.begin();
  shared.publish(shared.begin(), funding());
  shared.publish(slow, funding());
  assert.equal(heard, 1);
  stop();
  shared.publish(shared.begin(), funding());
  assert.equal(heard, 1);
});
