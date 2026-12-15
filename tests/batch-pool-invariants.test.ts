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
