import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay, setImmediate } from 'node:timers/promises';

import { openingReconcilerFor } from '@gyblos/buyer/channel-observer';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchSession,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchRecoveryRig } from './support/batch-recovery';
import { row } from './support/buyer-idle-rows';
import { multisellerLoopback } from './support/multiseller-session';
import { OFFLINE_RPC_URL, unsentRig, withRpc } from './support/unsent-opening';

async function stoppedBeforeReply(result: Promise<unknown>) {
  return Promise.race([
    result.then(
      () => true,
      () => true,
    ),
    delay(750, false),
  ]);
}

for (const phase of ['probe', 'credit'] as const) {
  void test(`a cancelled ${phase} releases its turn before catalog load and makes no late write`, async (t) => {
    const f = await multisellerLoopback(null);
    t.after(f.close);
    const catalog = await f.options.pool();
    t.after(catalog.dispose);
    const resolve = t.mock.method(catalog, 'resolve', async () => true);
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const entry = row('credit', { state: SESSION_STATES.CLOSED });
    assert.ok(entry.stored);
    entry.stored.settlementRefundAtomic = '20';
    const manager = createBuyerSessionPool({
      ...f.options,
      inspect: async () => [entry],
      pool: async () => {
        started.resolve();
        await resume.promise;
        return catalog;
      },
    });
    t.after(manager.close);
    const stop = new AbortController();
    async function probe() {
      const rig = await unsentRig(t);
      const reconcile = openingReconcilerFor(
        { releaseOpening: manager.resolveOpening },
        {
          rpcUrl: OFFLINE_RPC_URL,
          rpc: rig.local.rpc,
        },
      );
      return reconcile(rig.pool, rig.entries, {}, stop.signal);
    }
    const pending =
      phase === 'probe' ? probe() : manager.returnExpired(stop.signal);
    await started.promise;
    stop.abort();
    const stopped = await stoppedBeforeReply(pending);
    resume.resolve();
    await pending.catch(() => undefined);
    await setImmediate();
    assert.equal(resolve.mock.callCount(), 0);
    assert.equal(stopped, true);
  });
}

for (const phase of ['genesis', 'bound'] as const) {
  void test(`a cancelled recovery drops the journal lock during a stalled ${phase} read`, async (t) => {
    const rig = await batchRecoveryRig(t);
    const initial = await inspectBatchSession(rig.options.paths);
    assert.ok(initial);
    const stop = new AbortController();
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    let requestSignal: AbortSignal | undefined;
    let genesis = 0;
    const stall = async (config: { abortSignal: AbortSignal }) => {
      requestSignal = config.abortSignal;
      started.resolve();
      await resume.promise;
    };
    const rpc = withRpc(rig.local.rpc, {
      getGenesisHash: () => ({
        send: async (config: { abortSignal: AbortSignal }) => {
          genesis++;
          if (phase === 'genesis' && genesis === 2) await stall(config);
          return rig.local.rpc.getGenesisHash().send();
        },
      }),
      getAccountInfo: (
        ...args: Parameters<typeof rig.local.rpc.getAccountInfo>
      ) => ({
        send: async (config: { abortSignal: AbortSignal }) => {
          if (phase === 'bound') await stall(config);
          return rig.local.rpc.getAccountInfo(...args).send();
        },
      }),
    });
    const sends = rig.financial.vm.sends();
    const recovery = recoverBatchBuyer({
      ...rig.options,
      rpc,
      signal: stop.signal,
    });
    const result = recovery.then(
      () => false,
      () => true,
    );
    await Promise.race([started.promise, result]);
    assert.ok(requestSignal);
    stop.abort();
    const stopped = await stoppedBeforeReply(result);
    try {
      if (stopped) {
        const reopened = await createBatchBuyer(rig.financial.buyerOptions);
        await reopened.dispose();
      }
    } finally {
      resume.resolve();
    }
    assert.equal(await result, true);
    await setImmediate();
    assert.equal(stopped, true);
    assert.equal(requestSignal.aborted, true);
    assert.equal(rig.financial.vm.sends(), sends);
    assert.deepEqual(await inspectBatchSession(rig.options.paths), initial);
  });
}
