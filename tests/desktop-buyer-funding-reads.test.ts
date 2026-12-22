import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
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
  const shown = withSharedBalance(
    { order: statusBar, since: statusBar, funding: old },
    shared.newest(),
  );
  assert.equal(shown.order, billing);
  assert.equal(shown.funding?.balanceAtomic, '0');
  assert.equal(shown.funding?.solLamports, '4000');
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
    withSharedBalance(
      { order: slow, since: slow, funding: funding() },
      shared.newest(),
    ).funding?.balanceAtomic,
    '0',
  );
  const own = { order: fast, since: fast, funding: current };
  assert.equal(withSharedBalance(own, shared.newest()), own);
});

void test('a balance is shared only for the same wallet on the same network and keeps the seller facts of its own read', () => {
  const shared = createSharedBalance();
  const order = shared.begin();
  const own = {
    order,
    since: order,
    funding: funding({ channelId: 'channel', channelRemainingAtomic: '7' }),
  };
  shared.publish(shared.begin(), funding({ balanceAtomic: '1' }));
  assert.deepEqual(withSharedBalance(own, shared.newest()).funding, {
    ...own.funding,
    balanceAtomic: '1',
  });
  for (const other of [{ payer: 'payer-b' }, { network: DEVNET }] as const) {
    shared.publish(shared.begin(), funding({ ...other, balanceAtomic: '2' }));
    assert.equal(withSharedBalance(own, shared.newest()), own);
  }
  const unread = { order, since: order, funding: null };
  assert.equal(withSharedBalance(unread, shared.newest()), unread);
});

void test('a read that could not get the balance stays with its own screen', () => {
  const shared = createSharedBalance();
  const order = shared.begin();
  const own = { order, since: order, funding: funding() };
  shared.publish(
    shared.begin(),
    funding({ balanceAtomic: null, lastBalanceAtomic: '990000' }),
  );
  assert.equal(shared.newest(), null);
  assert.equal(withSharedBalance(own, shared.newest()), own);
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

void test('a read that overlaps an older one is only as new as that older read', async () => {
  const shared = createSharedBalance();
  const older = shared.begin();
  const joined = shared.begin();
  let idle = false;
  const settled = shared.whenIdle().then(() => {
    idle = true;
  });
  assert.equal(shared.end(older), older);
  await Promise.resolve();
  assert.equal(idle, false);
  const chained = shared.begin();
  assert.equal(shared.end(joined), older);
  assert.equal(shared.end(chained), older);
  await settled;
  const alone = shared.begin();
  assert.equal(shared.end(alone), alone);
  shared.publish(joined, funding(), older);
  assert.equal(shared.newest()?.since, older);
});

void test('every balance read of the window goes through the shared balance', async () => {
  const src = new URL('../apps/desktop/src/', import.meta.url);
  const files = await readdir(src, { recursive: true });
  const readers = [];
  for (const file of files) {
    if (!/\.tsx?$/.test(file)) continue;
    const text = await readFile(new URL(file, src), 'utf8');
    if (/desktopFunding\s*\??\.\s*balance\(/.test(text))
      readers.push(file.replaceAll('\\', '/'));
  }
  assert.deepEqual(readers, ['ui/useBuyerFunding.ts']);
});
