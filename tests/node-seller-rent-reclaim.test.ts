import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { DEVNET_GENESIS } from '@gyblos/config';
import { batchSellerPathsIn } from '@gyblos/config/home-payments';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { sellerChainPayments } from '@gyblos/node/chain-payments';
import { loadRole, setupRole } from '@gyblos/node/roles';
import {
  SELLER_RENT_PHASES,
  type SellerRentReclaimer,
} from '@gyblos/payments-upto/batch-rent-reclaim';
import { sellerRentDiagnostics } from '@gyblos/payments-upto/seller-rent-diagnostics';
import { startSellerRentReclaim } from '@gyblos/payments-upto/seller-rent-reclaim';
import {
  addSellerRentRecovery,
  readSellerRentTotals,
} from '@gyblos/payments-upto/seller-rent-state';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { doctor, line, scenario } from './support/doctor-fixture';
import { offline } from './support/upto-seller-rpc';

const CANARY = 'canary-rent-secret-7f3a';
const ZERO_SWEEP = { reclaimed: 0, lamports: 0n };
const ON_DEVNET = { network: SOLANA_NETWORKS.DEVNET };

async function withHome(run: () => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-seller-rent-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean) {
  const until = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > until) assert.fail('condition not reached');
    await delay(1);
  }
}

void test('rent recovery totals start at zero and add up across sweeps', () =>
  withHome(async () => {
    assert.deepEqual(await readSellerRentTotals(process.env), {
      lamports: 0n,
      channels: 0,
    });
    await addSellerRentRecovery(process.env, {
      lamports: 988_800n,
      channels: 1,
    });
    await addSellerRentRecovery(process.env, {
      lamports: 1_977_600n,
      channels: 2,
    });
    assert.deepEqual(await readSellerRentTotals(process.env), {
      lamports: 2_966_400n,
      channels: 3,
    });
  }));

void test('an unreadable rent total reads as zero so the doctor still runs', () =>
  withHome(async () => {
    const path = batchSellerPathsIn(process.env).rentTotals;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{not json');
    assert.deepEqual(await readSellerRentTotals(process.env), {
      lamports: 0n,
      channels: 0,
    });
  }));

void test('the sweep runs after its first delay, never overlaps and stops on close', async () => {
  let active = 0;
  let peak = 0;
  let sweeps = 0;
  let lastSignal: AbortSignal | undefined;
  const failures: unknown[] = [];
  const reclaimer: SellerRentReclaimer = {
    sweep: async (signal) => {
      lastSignal = signal;
      sweeps++;
      active++;
      peak = Math.max(peak, active);
      await delay(5);
      active--;
      return ZERO_SWEEP;
    },
  };
  const schedule = startSellerRentReclaim({
    reclaimer,
    firstSweepMs: 1,
    sweepMs: 1,
    failed: (error) => failures.push(error),
  });
  await waitFor(() => sweeps >= 3);
  await schedule.close();
  const atClose = sweeps;
  assert.equal(active, 0);
  await delay(20);
  assert.equal(sweeps, atClose);
  assert.equal(peak, 1);
  assert.equal(lastSignal?.aborted, true);
  assert.deepEqual(failures, []);
});

void test('a sweep that throws is reported and the schedule keeps running', async () => {
  let calls = 0;
  const failures: unknown[] = [];
  const reclaimer: SellerRentReclaimer = {
    sweep: async () => {
      calls++;
      throw new Error(CANARY);
    },
  };
  const schedule = startSellerRentReclaim({
    reclaimer,
    firstSweepMs: 1,
    sweepMs: 1,
    failed: (error) => failures.push(error),
  });
  await waitFor(() => calls >= 2);
  await schedule.close();
  assert.ok(failures.length >= 2);
  assert.ok(
    failures.every(
      (error) => error instanceof Error && error.message === CANARY,
    ),
  );
});

void test('failed sweeps are recorded by phase with catalog codes and no error text', () => {
  const records: unknown[] = [];
  const report = sellerRentDiagnostics((input) => {
    records.push(input);
  });
  report({ phase: SELLER_RENT_PHASES.SCAN, error: new Error(CANARY) });
  report({ phase: SELLER_RENT_PHASES.RECLAIM, error: new Error(CANARY) });
  report({ phase: SELLER_RENT_PHASES.RECORD, error: new Error(CANARY) });
  report({ phase: SELLER_RENT_PHASES.SWEEP, error: new Error(CANARY) });
  const text = JSON.stringify(records);
  assert.equal(text.includes(CANARY), false);
  const written: { code: string; phase: string }[] = JSON.parse(text);
  assert.deepEqual(
    written.map((record) => record.code),
    [
      'SELLER_RENT_SCAN_FAILED',
      'SELLER_RENT_RECLAIM_FAILED',
      'SELLER_RENT_RECORD_FAILED',
      'SELLER_RENT_SWEEP_FAILED',
    ],
  );
});

void test('a seller whose payments start runs the rent sweep until they close', () =>
  withHome(async () => {
    await setupRole({
      role: P2P_ROLES.SELLER,
      mint: (await generateKeyPairSigner()).address,
    });
    const role = await loadRole(P2P_ROLES.SELLER);
    assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
    let sweeps = 0;
    const reclaimer: SellerRentReclaimer = {
      sweep: async () => {
        sweeps++;
        return ZERO_SWEEP;
      },
    };
    const payments = await sellerChainPayments(
      async () => DEVNET_GENESIS,
      offline().rpc,
      { reclaimer, firstSweepMs: 1, sweepMs: 1 },
    )(role, ON_DEVNET);
    await waitFor(() => sweeps >= 1);
    await payments.close();
    const atClose = sweeps;
    await delay(20);
    assert.equal(sweeps, atClose);
  }));

void test('the seller doctor reports the rent recovered so far', () =>
  scenario({}, async (run) => {
    await addSellerRentRecovery(
      { GYBLOS_HOME: run.home },
      { lamports: 1_977_600n, channels: 2 },
    );
    const { output } = await doctor(run);
    assert.equal(
      line(output, 'recovered').trim(),
      'rent recovered  0.001977600 SOL from 2 channel(s)',
    );
  }));

void test('the rent recovered line stays out of the public seller identity block', () =>
  scenario({}, async (run) => {
    await addSellerRentRecovery(
      { GYBLOS_HOME: run.home },
      { lamports: 1_977_600n, channels: 2 },
    );
    const { output } = await doctor(run);
    const identity = output.slice(output.indexOf('Seller identity'));
    assert.equal(identity.includes('rent recovered'), false);
  }));

void test('the seller doctor reports zero rent recovered before any sweep', () =>
  scenario({}, async (run) => {
    const { output } = await doctor(run);
    assert.equal(
      line(output, 'recovered').trim(),
      'rent recovered  0.000000000 SOL from 0 channel(s)',
    );
  }));

void test('closing the rent scheduler stops waiting for a sweep the RPC never answers', async () => {
  let started = 0;
  const schedule = startSellerRentReclaim({
    reclaimer: {
      sweep: () => {
        started += 1;
        return new Promise<never>(() => {});
      },
    },
    failed: () => {},
    firstSweepMs: 1,
    sweepMs: 1,
    closeMs: 10,
  });
  await waitFor(() => started === 1);
  const outcome = await Promise.race([
    schedule.close().then(() => 'closed'),
    delay(1_000).then(() => 'still waiting'),
  ]);
  assert.equal(outcome, 'closed');
});

void test('an unreadable rent total does not block the next recovery from being recorded', () =>
  withHome(async () => {
    const path = batchSellerPathsIn(process.env).rentTotals;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, '{not json', { mode: 0o600 });
    await addSellerRentRecovery(process.env, {
      lamports: 988_800n,
      channels: 1,
    });
    assert.deepEqual(await readSellerRentTotals(process.env), {
      lamports: 988_800n,
      channels: 1,
    });
  }));

void test('a negative recovery is refused and leaves the recorded totals unchanged', () =>
  withHome(async () => {
    await addSellerRentRecovery(process.env, {
      lamports: 988_800n,
      channels: 1,
    });
    await assert.rejects(
      addSellerRentRecovery(process.env, {
        lamports: -2_327_360n,
        channels: 1,
      }),
      RangeError,
    );
    await assert.rejects(
      addSellerRentRecovery(process.env, { lamports: 1n, channels: -1 }),
      RangeError,
    );
    assert.deepEqual(await readSellerRentTotals(process.env), {
      lamports: 988_800n,
      channels: 1,
    });
  }));
