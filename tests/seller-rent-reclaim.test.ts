import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';

import {
  address,
  generateKeyPairSigner,
  type KeyPairSigner,
} from '@solana/kit';
import { SOLANA_DEVNET_CAIP2 } from '@x402/svm';

import {
  createSellerRentReclaimer,
  type SellerRentFailure,
  type SellerRentRecovery,
} from '@gyblos/payments-upto/batch-rent-reclaim';

import {
  chainDouble,
  channelRow,
  CLOSING,
  DISTRIBUTED,
  newAddress,
  OPEN,
  RENT,
  SEALED,
} from './support/seller-rent-double';

const noSleep = async () => {};

function reclaimer(
  feePayer: KeyPairSigner,
  double: ReturnType<typeof chainDouble>,
  options: {
    record?: (recovery: SellerRentRecovery) => Promise<void>;
    maxTxsPerSweep?: number;
  } = {},
) {
  const recoveries: SellerRentRecovery[] = [];
  const failures: SellerRentFailure[] = [];
  const sweeper = createSellerRentReclaimer({
    rpc: double.rpc,
    facilitator: double.facilitator,
    feePayer,
    network: SOLANA_DEVNET_CAIP2,
    sleep: noSleep,
    record: async (recovery) => {
      recoveries.push(recovery);
      await options.record?.(recovery);
    },
    report: (failure) => failures.push(failure),
    maxTxsPerSweep: options.maxTxsPerSweep,
  });
  return { sweeper, recoveries, failures };
}

void test('a sweep reclaims only this seller’s distributed channels past the open-slot window', async () => {
  const feePayer = await generateKeyPairSigner();
  const other = await newAddress();
  const rows = [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 100n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 101n }),
    await channelRow(feePayer.address, { status: OPEN, openSlot: 100n }),
    await channelRow(feePayer.address, { status: SEALED, openSlot: 100n }),
    await channelRow(feePayer.address, { status: CLOSING, openSlot: 100n }),
    await channelRow(feePayer.address, {
      status: DISTRIBUTED,
      openSlot: 100n,
      rentPayer: other,
    }),
  ];
  const double = chainDouble(feePayer.address, rows);
  const { sweeper, recoveries, failures } = reclaimer(feePayer, double);
  const result = await sweeper.sweep();
  const sent = double.chain.sent.flatMap((tx) => tx.channels);
  assert.deepEqual(
    [...sent].sort(),
    [String(rows[0]!.pubkey), String(rows[1]!.pubkey)].sort(),
  );
  assert.deepEqual(result, { reclaimed: 2, lamports: 2n * RENT });
  assert.deepEqual(recoveries, [{ lamports: 2n * RENT, channels: 2 }]);
  assert.deepEqual(failures, []);
  assert.deepEqual(double.chain.scans[0], [
    { dataSize: 256n },
    { memcmp: { bytes: feePayer.address, encoding: 'base58', offset: 216n } },
  ]);
});

void test('each reclaim transaction holds at most sixteen channels, one reclaim each and a compute limit sized to them', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await Promise.all(
    Array.from({ length: 37 }, () =>
      channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    ),
  );
  const double = chainDouble(feePayer.address, rows);
  const { sweeper } = reclaimer(feePayer, double);
  const result = await sweeper.sweep();
  const sizes = double.chain.sent.map((tx) => tx.channels.length);
  assert.deepEqual(sizes, [16, 16, 5]);
  for (const tx of double.chain.sent) {
    assert.equal(tx.instructions, tx.channels.length + 1);
    assert.deepEqual(tx.computeUnits, [25_000 + 5_000 * tx.channels.length]);
  }
  assert.equal(result.reclaimed, 37);
});

void test('a sweep sends no more transactions than its budget, and the next sweep takes the rest', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await Promise.all(
    Array.from({ length: 37 }, () =>
      channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    ),
  );
  const double = chainDouble(feePayer.address, rows);
  const { sweeper } = reclaimer(feePayer, double, { maxTxsPerSweep: 2 });
  assert.equal((await sweeper.sweep()).reclaimed, 32);
  assert.equal(double.chain.sent.length, 2);
  assert.equal((await sweeper.sweep()).reclaimed, 5);
  assert.equal(double.chain.sent.length, 3);
});

void test('an unconfirmed reclaim is neither counted nor reported, and the channel is still there next sweep', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ];
  const double = chainDouble(feePayer.address, rows);
  double.chain.unconfirmed = true;
  const { sweeper, recoveries, failures } = reclaimer(feePayer, double);
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 0,
    lamports: 0n,
  });
  assert.equal(double.chain.sent.length, 1);
  assert.deepEqual(recoveries, []);
  assert.deepEqual(failures, []);
  double.chain.unconfirmed = false;
  assert.equal((await sweeper.sweep()).reclaimed, 2);
});

void test('a refused batch is split until the refused channel stands alone, and that channel is retried on every sweep', async () => {
  const feePayer = await generateKeyPairSigner();
  const good1 = await channelRow(feePayer.address, {
    status: DISTRIBUTED,
    openSlot: 0n,
  });
  const poison = await channelRow(feePayer.address, {
    status: DISTRIBUTED,
    openSlot: 0n,
  });
  const good2 = await channelRow(feePayer.address, {
    status: DISTRIBUTED,
    openSlot: 0n,
  });
  const double = chainDouble(feePayer.address, [good1, poison, good2]);
  double.chain.refused.add(String(poison.pubkey));
  const { sweeper, failures } = reclaimer(feePayer, double);
  assert.equal((await sweeper.sweep()).reclaimed, 2);
  assert.deepEqual(
    double.chain.sent.map((tx) => tx.channels.length),
    [3, 1, 2, 1, 1],
  );
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['reclaim'],
  );
  assert.deepEqual(await sweeper.sweep(), { reclaimed: 0, lamports: 0n });
  assert.deepEqual(await sweeper.sweep(), { reclaimed: 0, lamports: 0n });
  assert.deepEqual(
    double.chain.sent.map((tx) => tx.channels.length),
    [3, 1, 2, 1, 1, 1, 1],
  );
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['reclaim', 'reclaim', 'reclaim'],
  );
});

void test('a scan the RPC refuses is reported as a scan failure and sends nothing', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.scanFails = true;
  const { sweeper, failures } = reclaimer(feePayer, double);
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 0,
    lamports: 0n,
  });
  assert.equal(double.chain.sent.length, 0);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['scan'],
  );
});

void test('a blockhash the RPC cannot give stops the sweep with one reclaim failure', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.blockhashFails = true;
  const { sweeper, failures } = reclaimer(feePayer, double);
  assert.equal((await sweeper.sweep()).reclaimed, 0);
  assert.equal(double.chain.sent.length, 0);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['reclaim'],
  );
});

void test('an accounting failure keeps the reclaim, is reported as a record failure, and the sweep goes on', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  const { sweeper, failures } = reclaimer(feePayer, double, {
    record: async () => {
      throw new Error('disk full');
    },
  });
  assert.equal((await sweeper.sweep()).reclaimed, 1);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['record'],
  );
  assert.equal(double.chain.rows.size, 0);
});

void test('an unreadable receipt keeps the channel count and reports a record failure without an amount', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  double.chain.receiptFails = true;
  const { sweeper, recoveries, failures } = reclaimer(feePayer, double);
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 2,
    lamports: 0n,
  });
  assert.deepEqual(recoveries, [{ lamports: 0n, channels: 2 }]);
  assert.deepEqual(
    failures.map((failure) => failure.phase),
    ['record'],
  );
});

void test('an aborted sweep sends nothing', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  const { sweeper } = reclaimer(feePayer, double);
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await sweeper.sweep(controller.signal), {
    reclaimed: 0,
    lamports: 0n,
  });
  assert.equal(double.chain.sent.length, 0);
});

void test('a channel the chain refuses on several sweeps is still reclaimed once the chain accepts it', async () => {
  const feePayer = await generateKeyPairSigner();
  const double = chainDouble(feePayer.address, [
    await channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
  ]);
  const channel = String([...double.chain.rows.keys()][0]);
  double.chain.refused.add(channel);
  const { sweeper, recoveries } = reclaimer(feePayer, double);
  for (let sweep = 0; sweep < 4; sweep += 1)
    assert.equal((await sweeper.sweep()).reclaimed, 0);
  double.chain.refused.delete(channel);
  assert.deepEqual(await sweeper.sweep(), {
    reclaimed: 1,
    lamports: RENT,
  });
  assert.deepEqual(recoveries, [{ lamports: RENT, channels: 1 }]);
  assert.equal(double.chain.rows.size, 0);
});

void test('refused channels spread through the scan do not hold back the healthy ones behind them', async () => {
  const feePayer = await generateKeyPairSigner();
  const rows = await Promise.all(
    Array.from({ length: 256 }, () =>
      channelRow(feePayer.address, { status: DISTRIBUTED, openSlot: 0n }),
    ),
  );
  const double = chainDouble(feePayer.address, rows);
  for (const row of rows.filter((_, index) => index % 16 === 0))
    double.chain.refused.add(String(row.pubkey));
  const { sweeper } = reclaimer(feePayer, double);
  let reclaimed = 0;
  for (let sweep = 0; sweep < 8; sweep += 1)
    reclaimed += (await sweeper.sweep()).reclaimed;
  assert.equal(reclaimed, 240);
});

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
  for (let sweep = 0; sweep < 5; sweep += 1)
    assert.equal((await sweeper.sweep()).reclaimed, 0);
  assert.ok(
    double.chain.statusFailures > 0,
    'lookups stopped before 10 failures',
  );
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
