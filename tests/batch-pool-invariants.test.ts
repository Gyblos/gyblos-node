import assert from 'node:assert/strict';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import fc from 'fast-check';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  poolCommands,
  poolModel,
  poolReal,
  restorePrefix,
  sellerOf,
  snapshot,
} from './support/pool-invariant-model';
import { hold, observe } from './support/pool-observation';
import {
  closeStep,
  executeStep,
  interruptStep,
  reopen,
  setAcceptance,
  shuttered,
} from './support/pool-steps';

const RUNS = Number(process.env.GYBLOS_INVARIANTS_RUNS ?? 150);
const SEED = process.env.GYBLOS_INVARIANTS_SEED;
const seed = SEED === undefined ? {} : { seed: Number(SEED) };

void test('buyer pool invariants A1-A9 hold across every generated command sequence', async () => {
  await fc.assert(
    fc.asyncProperty(poolCommands(), async (commands) => {
      const opened = await poolReal();
      try {
        await fc.asyncModelRun(
          () => ({ model: poolModel(), real: opened.real }),
          commands,
        );
      } finally {
        await opened.close();
      }
    }),
    { numRuns: RUNS, ...seed },
  );
});

void test('a restored uncertain channel settles before the next request replaces it (A5, A6)', async () => {
  const opened = await poolReal();
  try {
    const { real } = opened;
    const charged = new Set<string>();
    assert.equal(await interruptStep(real, charged, 1, 10), 'admitted');
    await snapshot(real);
    real.clock += 1;
    for (const rig of real.fixture.rigs) rig.time(real.clock);
    assert.equal(await closeStep(real, 1), 'closed');
    const [closed] = await real.pool.list();
    assert.ok(closed?.stored?.settled);
    const charge = closed.stored.settlementChargeAtomic;
    assert.ok(charge && BigInt(charge) > 0n);
    const before = await restorePrefix(real, 0);
    assert.equal(before.rows[0]?.uncertain, true);
    assert.equal(before.rows[0]?.channelId, closed.stored.snapshot.channelId);
    const outcome = await executeStep(real, charged, 1, 11);
    const after = await observe(real);
    hold(real, before, after, `execute:${outcome}`);
    assert.notEqual(
      after.rows[0]?.channelId,
      before.rows[0]?.channelId,
      'A5 settlement must precede a replacement in this scenario',
    );
    assert.equal(after.rows[0]?.prior, BigInt(charge));
  } finally {
    await opened.close();
  }
});

for (const lost of [false, true])
  void test(`a buyer restored to older records is answered on the same channel by the seller that still held a question (approval lost again: ${lost})`, async () => {
    const opened = await poolReal();
    try {
      const { real } = opened;
      const charged = new Set<string>();
      const files = real.fixture.paths.directory;
      const older = join(real.prefixes, 'older');
      const seller = real.fixture.rigs[0]!.seller();
      const held = async () => {
        const { cumulativeAtomic, reservedAtomic } = await seller.snapshot();
        return [cumulativeAtomic, reservedAtomic !== '0'];
      };
      assert.equal(await executeStep(real, charged, 0, 10), 'admitted');
      await cp(files, older, { recursive: true });
      assert.equal(await interruptStep(real, charged, 0, 11), 'admitted');
      const [once] = await held();
      assert.deepEqual(await held(), [once, true]);
      await shuttered(real);
      await rm(files, { recursive: true, force: true });
      await cp(older, files, { recursive: true });
      await reopen(real);
      if (lost) {
        assert.equal(await interruptStep(real, charged, 0, 12), 'admitted');
        assert.deepEqual(await held(), [once, true]);
      }
      assert.equal(await executeStep(real, charged, 0, 13), 'admitted');
      const paid = BigInt(String(once)) * (lost ? 3n : 2n);
      assert.deepEqual(await held(), [String(paid), false]);
      const [row, ...others] = await real.pool.list();
      assert.equal(others.length, 0);
      assert.equal(row?.stored?.snapshot.cumulativeAtomic, String(paid));
      assert.equal(await executeStep(real, charged, 1, 14), 'admitted');
    } finally {
      await opened.close();
    }
  });

void test('the coherence oracle refuses a hand-edited journal, so every read above proves a transition', async () => {
  const opened = await poolReal();
  try {
    const offer = opened.real.fixture.offers[0]!;
    await opened.real.buyer.execute(
      await offer.quote(1),
      offer.input,
      AbortSignal.timeout(30_000),
    );
    const seller = sellerOf(opened.real, 0);
    const statePath = batchPoolChannelPaths(
      opened.real.fixture.paths,
      seller,
    ).state;
    const entry = (await inspectBatchPool(opened.real.fixture.paths)).find(
      (row) => row.terms.sellerNodeId === seller,
    );
    const cumulative = entry?.stored?.snapshot.cumulativeAtomic ?? '';
    assert.notEqual(cumulative, '');
    const journal = await readFile(statePath, 'utf8');
    const edited = journal.replace(
      `"cumulativeAtomic":"${cumulative}"`,
      `"cumulativeAtomic":"${BigInt(cumulative) + 1n}"`,
    );
    assert.notEqual(
      edited,
      journal,
      'the journal carries the cumulative total',
    );
    await writeFile(statePath, edited);
    await assert.rejects(inspectBatchPool(opened.real.fixture.paths), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  } finally {
    await opened.close();
  }
});

void test('a retiring renewal records the settled generation charge as prior spending (A6)', async () => {
  const opened = await poolReal();
  try {
    const real = opened.real;
    const seller = sellerOf(real, 0);
    const offer = real.fixture.offers[0]!;
    await real.buyer.execute(
      await offer.quote(1),
      offer.input,
      AbortSignal.timeout(30_000),
    );
    await real.buyer.settle(AbortSignal.timeout(30_000));
    real.clock += 1;
    for (const rig of real.fixture.rigs) rig.time(real.clock);
    const settled = (await real.pool.list()).find(
      (entry) => entry.terms.sellerNodeId === seller,
    )!;
    const charged = settled.stored!.snapshot.cumulativeAtomic;
    assert.notEqual(charged, '0');
    await real.buyer.close();
    await real.pool.dispose();
    await reopen(real);
    const row = (await real.pool.list()).find(
      (entry) => entry.terms.sellerNodeId === seller,
    )!;
    await real.pool.renew(
      seller,
      row.stored!.snapshot.channelId!,
      { ...row.terms, expiresAt: row.terms.expiresAt + 1 },
      true,
    );
    const renewed = (await real.pool.list()).find(
      (entry) => entry.terms.sellerNodeId === seller,
    )!;
    assert.equal(renewed.priorSpentAtomic, charged);
    assert.equal(renewed.stored?.snapshot.channelId, '');
  } finally {
    await opened.close();
  }
});

void test('a retiring renewal after a settlement below its cumulative keeps the pool readable', async () => {
  const opened = await poolReal();
  try {
    const real = opened.real;
    const seller = sellerOf(real, 0);
    const offer = real.fixture.offers[0]!;
    setAcceptance(real, 0, true);
    await real.buyer.execute(
      await offer.quote(10),
      offer.input,
      AbortSignal.timeout(30_000),
    );
    const unacknowledged = (await real.pool.list()).find(
      (entry) => entry.terms.sellerNodeId === seller,
    )!;
    assert.equal(
      unacknowledged.uncertain,
      true,
      'the lost approval leaves the row uncertain',
    );
    await real.buyer.settle(AbortSignal.timeout(30_000));
    setAcceptance(real, 0, false);
    real.clock += 1;
    for (const rig of real.fixture.rigs) rig.time(real.clock);
    await real.buyer.close();
    await real.pool.dispose();
    await reopen(real);
    const row = (await real.pool.list()).find(
      (entry) => entry.terms.sellerNodeId === seller,
    )!;
    await real.pool.renew(
      seller,
      row.stored!.snapshot.channelId!,
      { ...row.terms, expiresAt: row.terms.expiresAt + 1 },
      true,
    );
    const renewed = (await real.pool.list()).find(
      (entry) => entry.terms.sellerNodeId === seller,
    )!;
    assert.equal(renewed.priorSpentAtomic, undefined);
    assert.notEqual(renewed.stored, undefined);
  } finally {
    await opened.close();
  }
});
