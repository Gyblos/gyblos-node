import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reconcileOpeningAt } from '@gyblos/buyer/channel-observer';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';

import { OFFLINE_RPC_URL, unsentRig } from './support/unsent-opening';

void test('the selected seller opening is probed before a stalled row of another seller uses the budget', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const [row] = entries;
  const stalledSeller = 'ff'.repeat(32);
  const stalled = {
    ...row!,
    terms: { ...row!.terms, sellerNodeId: stalledSeller },
  };
  const flights = new Map<
    string,
    { proof: Promise<boolean>; owner: AbortSignal }
  >([
    [
      batchPoolChannelPaths(pool, stalledSeller).state,
      {
        proof: new Promise<boolean>(() => undefined),
        owner: new AbortController().signal,
      },
    ],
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
    [stalled, row!],
    { nodeId: rig.terms.sellerNodeId },
    new AbortController().signal,
  );

  assert.equal(result, true);
  assert.equal(released.length, 1);
});
