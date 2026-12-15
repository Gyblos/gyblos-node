import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import fc from 'fast-check';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  poolCommands,
  poolModel,
  poolReal,
  sellerOf,
} from './support/pool-invariant-model';
import { reopen, setAcceptance } from './support/pool-steps';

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
    await assert.rejects(
      real.buyer.execute(
        await offer.quote(10),
        offer.input,
        AbortSignal.timeout(30_000),
      ),
      'the interrupted request leaves the row uncertain',
    );
    setAcceptance(real, 0, false);
    await real.buyer.settle(AbortSignal.timeout(30_000));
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
