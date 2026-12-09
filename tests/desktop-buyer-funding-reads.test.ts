import assert from 'node:assert/strict';
import test from 'node:test';

import { createBuyerFundingReads } from '@gyblos/desktop/buyer-funding-reads';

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
