import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';

import { generateKeyPairSigner, type KeyPairSigner } from '@solana/kit';
import { SOLANA_DEVNET_CAIP2 } from '@x402/svm';

import { createSellerRentReclaimer } from '@gyblos/payments-upto/batch-rent-reclaim';

import {
  chainDouble,
  channelRow,
  DISTRIBUTED,
  RENT,
} from './support/seller-rent-double';
import { reclaimer } from './support/seller-rent-reclaimer';

function distributedRows(feePayer: KeyPairSigner, count: number) {
  return Promise.all(
    Array.from({ length: count }, () =>
      channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    ),
  );
}

async function sentUnconfirmed(count: number) {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(
    feePayer.address,
    await distributedRows(feePayer, count),
  );
  double.chain.unconfirmed = true;
  const rig = reclaimer(feePayer, double);
  assert.equal((await rig.sweeper.sweep()).reclaimed, 0);
  double.chain.rows.clear();
  double.chain.unconfirmed = false;
  return { double, ...rig };
}

void test('a reclaim that lands after the recent status cache has expired is still counted', async () => {
  const { double, sweeper, recoveries } = await sentUnconfirmed(2);
  double.chain.statusCacheExpired = true;
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 2,
    lamports: 2n * RENT,
  });
  assert.deepEqual(recoveries, [{ lamports: 2n * RENT, channels: 2 }]);
});

void test('a status lookup that fails once is tried again on the next sweep', async () => {
  const { double, sweeper, recoveries, failures } = await sentUnconfirmed(2);
  double.chain.statusFailures = 1;
  assert.equal((await sweeper.sweep()).reclaimed, 0);
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 2,
    lamports: 2n * RENT,
  });
  assert.deepEqual(recoveries, [{ lamports: 2n * RENT, channels: 2 }]);
  assert.equal(failures.length, 1);
});

void test('a status lookup that keeps failing stops being retried', async () => {
  const { double, sweeper } = await sentUnconfirmed(1);
  double.chain.statusFailures = 10;
  const lookups = double.chain.statusLookups;
  for (let sweep = 0; sweep < 5; sweep += 1)
    assert.equal((await sweeper.sweep()).reclaimed, 0);
  assert.equal(double.chain.statusLookups - lookups, 3);
  double.chain.statusFailures = 0;
  assert.equal((await sweeper.sweep()).reclaimed, 0);
});

void test('a channel whose send fails without a preflight answer does not hold back its batch-mates', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await distributedRows(feePayer, 32);
  const double = chainDouble(feePayer.address, rows);
  double.chain.sendFails.add(String(rows[0]!.pubkey));
  const { sweeper } = reclaimer(feePayer, double);
  let reclaimed = 0;
  for (let sweep = 0; sweep < 4; sweep += 1)
    reclaimed += (await sweeper.sweep()).reclaimed;
  assert.equal(reclaimed, 31);
});

void test('a sweep stopped while its blockhash is pending sends nothing', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(
    feePayer.address,
    await distributedRows(feePayer, 1),
  );
  let open: () => void = () => {};
  double.chain.blockhashGate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const { sweeper } = reclaimer(feePayer, double);
  const controller = new AbortController();
  const sweep = sweeper.sweep(controller.signal);
  for (
    let tick = 0;
    tick < 1_000 && double.chain.blockhashCalls === 0;
    tick += 1
  )
    await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(double.chain.blockhashCalls, 1);
  controller.abort();
  open();
  assert.equal((await sweep).reclaimed, 0);
  assert.equal(double.chain.sent.length, 0);
});

void test('refused channels take turns, so a budget full of refusals does not starve the rest', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await distributedRows(feePayer, 25);
  const double = chainDouble(feePayer.address, rows);
  for (const row of rows) double.chain.refused.add(String(row.pubkey));
  const { sweeper } = reclaimer(feePayer, double);
  for (let sweep = 0; sweep < 3; sweep += 1) await sweeper.sweep();
  const later = double.chain.sent.length;
  for (let sweep = 0; sweep < 3; sweep += 1) await sweeper.sweep();
  const attempted = new Set(
    double.chain.sent.slice(later).flatMap((sent) => sent.channels),
  );
  assert.equal(attempted.size, 25);
});

void test('a sweep leaves no abort listener on the signal it was given', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.lagPolls = 1;
  const sweeper = createSellerRentReclaimer({
    rpc: double.rpc,
    facilitator: double.facilitator,
    feePayer,
    network: SOLANA_DEVNET_CAIP2,
    record: async () => {},
    report: () => {},
  });
  const controller = new AbortController();
  assert.equal((await sweeper.sweep(controller.signal)).reclaimed, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

void test('a reclaim that lands after its confirmation timed out is counted by the next sweep', async () => {
  const { sweeper, recoveries } = await sentUnconfirmed(2);
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 2,
    lamports: 2n * RENT,
  });
  assert.deepEqual(recoveries, [{ lamports: 2n * RENT, channels: 2 }]);
});

void test('a stopped sweep does not wait for a channel scan the chain never answers', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(
    feePayer.address,
    await distributedRows(feePayer, 2),
  );
  double.chain.scanHangs = true;
  const { sweeper, failures } = reclaimer(feePayer, double);
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), 20);
  let limit: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    sweeper.sweep(controller.signal),
    new Promise<'hung'>((resolve) => {
      limit = setTimeout(() => resolve('hung'), 1_000);
    }),
  ]);
  clearTimeout(stop);
  clearTimeout(limit);
  assert.deepEqual(outcome, { reclaimed: 0, lamports: 0n });
  assert.deepEqual(double.chain.sent, []);
  assert.deepEqual(failures, []);
});
