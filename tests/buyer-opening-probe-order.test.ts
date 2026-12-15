import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reconcileOpeningAt } from '@gyblos/buyer/channel-observer';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';

import {
  channelPaths,
  OFFLINE_RPC_URL,
  REQUEST_ID,
  unsentRig,
} from './support/unsent-opening';

void test('the selected seller opening is probed before a stalled row of another seller uses the budget', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const [row] = entries;
  const stalledSeller = 'ff'.repeat(32);
  const stalled = {
    ...row!,
    terms: { ...row!.terms, sellerNodeId: stalledSeller },
  };
  const trailingSeller = 'dd'.repeat(32);
  const trailing = {
    ...row!,
    terms: { ...row!.terms, sellerNodeId: trailingSeller },
  };
  const stalledFlight = {
    proof: new Promise<boolean>(() => undefined),
    owner: new AbortController().signal,
  };
  const flights = new Map<
    string,
    { proof: Promise<boolean>; owner: AbortSignal }
  >([
    [batchPoolChannelPaths(pool, stalledSeller).state, stalledFlight],
    [batchPoolChannelPaths(pool, trailingSeller).state, stalledFlight],
  ]);
  const reconcile = reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc: local.rpc,
    diagnostics: (record) => records.push(record),
    release,
    flights,
    budgetMs: 1_000,
  });

  const result = await reconcile(
    pool,
    [stalled, row!, trailing],
    { nodeId: rig.terms.sellerNodeId },
    new AbortController().signal,
  );

  assert.equal(result, true);
  assert.equal(released.length, 1);
});

void test('a selected seller retired in this selection is not probed even when it is moved first', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const [row] = entries;
  const unprobeable = {
    ...row!,
    terms: { ...row!.terms, sellerNodeId: 'ee'.repeat(32) },
    stored: undefined,
  };
  const reconcile = reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc: local.rpc,
    diagnostics: (record) => records.push(record),
    release,
    flights: new Map(),
  });

  const result = await reconcile(
    pool,
    [unprobeable, row!],
    {
      nodeId: rig.terms.sellerNodeId,
      retiredSellerIds: new Set([rig.terms.sellerNodeId]),
    },
    new AbortController().signal,
  );

  assert.equal(result, false);
  assert.deepEqual(released, []);
  assert.deepEqual(records, []);
  assert.equal(
    (await inspectBatchSession(channelPaths(rig)))!.openingPending,
    true,
  );
});

void test('a selected seller request still owned by this process is not probed when moved first', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const [row] = entries;
  const unprobeable = {
    ...row!,
    terms: { ...row!.terms, sellerNodeId: 'ee'.repeat(32) },
    stored: undefined,
  };
  const reconcile = reconcileOpeningAt({
    rpcUrl: OFFLINE_RPC_URL,
    rpc: local.rpc,
    diagnostics: (record) => records.push(record),
    release,
    flights: new Map(),
  });

  const result = await reconcile(
    pool,
    [unprobeable, row!],
    {
      nodeId: rig.terms.sellerNodeId,
      activeRequest: (id, seller) =>
        id === REQUEST_ID && seller === rig.terms.sellerNodeId,
    },
    new AbortController().signal,
  );

  assert.equal(result, false);
  assert.deepEqual(released, []);
  assert.deepEqual(records, []);
});
