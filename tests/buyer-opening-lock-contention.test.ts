import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  DIAGNOSTIC_OUTCOMES,
  PRIVATE_FILE_CODES,
} from '@gyblos/runtime/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';
import { OPENING_STATUS } from '@gyblos/protocol/payment-session';

import {
  channelPaths,
  reconciler,
  unsentRig,
  type Records,
  type Rig,
} from './support/unsent-opening';

const NOW = 1_800_000_000_000;

// The live buyer session of a chat or prepare: it keeps the seller's journal open after its opening.
async function holdJournal(rig: Rig) {
  const vm = rig.vm;
  return createBatchBuyer({
    terms: rig.terms,
    paths: channelPaths(rig),
    payer: vm.payer,
    now: () => NOW,
    hints: async () => ({
      blockhash: vm.hints().recentBlockhash,
      lastValidBlockHeight: vm.hints().lastValidBlockHeight,
      slot: vm.hints().recentSlot,
    }),
    openingStatus: async () => OPENING_STATUS.UNKNOWN,
  });
}

function failureCodes(records: Records) {
  return records
    .filter((record) => record.outcome === DIAGNOSTIC_OUTCOMES.FAILURE)
    .map((record) => record.code);
}

void test('a stale opening probed while a live buyer session of this process holds its journal asks that session and fails nothing', async (t) => {
  const { rig, local, release, released, records, pool, entries } =
    await unsentRig(t);
  const owner = await holdJournal(rig);
  t.after(() => owner.dispose());
  const asked: string[] = [];
  const reconcile = reconciler(
    local.rpc,
    release,
    records,
    undefined,
    async (sellerNodeId) => {
      asked.push(sellerNodeId);
      return true;
    },
  );

  const result = await reconcile(pool, entries, {}, new AbortController().signal);

  assert.equal(result, false);
  assert.deepEqual(asked, [rig.terms.sellerNodeId]);
  assert.deepEqual(released, []);
  assert.deepEqual(failureCodes(records), []);
});

void test('a stale opening probed while a short operation of this process holds its journal waits for it and proves absence', async (t) => {
  const { rig, local, release, released, records, pool, entries } =
    await unsentRig(t);
  const lock = await acquireProcessLock(channelPaths(rig).lock);
  const freed = delay(150).then(() => lock.release());
  const reconcile = reconciler(local.rpc, release, records);

  const result = await reconcile(pool, entries, {}, new AbortController().signal);
  await freed;

  assert.equal(result, true);
  assert.equal(released.length, 1);
  assert.deepEqual(failureCodes(records), []);
});

void test('a journal held by another live process still fails at once and is not waited for', async (t) => {
  const { rig, local, release, released, records, pool, entries } =
    await unsentRig(t);
  const lockPath = channelPaths(rig).lock;
  await writeFile(
    lockPath,
    JSON.stringify({ pid: process.ppid, host: hostname() }),
    { flag: 'wx', mode: 0o600 },
  );
  t.after(() => rm(lockPath, { force: true }));
  const reconcile = reconciler(local.rpc, release, records);
  const started = performance.now();

  const result = await reconcile(pool, entries, {}, new AbortController().signal);

  assert.equal(result, false);
  assert.ok(performance.now() - started < 2_000);
  assert.deepEqual(released, []);
  assert.deepEqual(failureCodes(records), [PRIVATE_FILE_CODES.UNAVAILABLE]);
});
