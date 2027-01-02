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
import { NOW, row } from './support/buyer-idle-rows';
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

for (const action of ['OBSERVE', 'RECOVER']) {
  for (const phase of ['catalog', 'seller lookup']) {
    void test(`OPEN ${action} releases its turn, pass and shutdown during suspended ${phase}`, async (t) => {
      const f = await multisellerLoopback(null);
      t.after(f.close);
      const catalog = await f.options.pool();
      const entry = row('seller', {
        expiresAt: action === 'OBSERVE' ? NOW : 0,
      });
      const started = batchDeferred<void>();
      const resume = batchDeferred<void>();
      const stall = async () => {
        started.resolve();
        await resume.promise;
      };
      const get = t.mock.method(
        catalog,
        'get',
        async (sellerNodeId: string) => {
          assert.equal(sellerNodeId, entry.terms.sellerNodeId);
          if (phase === 'seller lookup') await stall();
          return entry;
        },
      );
      const resolve = t.mock.method(catalog, 'resolve', async () => true);
      const withdraw = t.mock.fn(async () => undefined);
      const inspect = t.mock.fn(async () => [entry]);
      const manager = createBuyerSessionPool({
        ...f.options,
        now: () => NOW,
        inspect,
        withdrawExpired: withdraw,
        pool: async () => {
          if (phase === 'catalog') await stall();
          return catalog;
        },
      });
      t.after(manager.close);
      const stop = new AbortController();
      const pass = manager.returnExpired(stop.signal);
      await Promise.race([started.promise, pass]);
      stop.abort();
      const stopped = await stoppedBeforeReply(pass);
      const calls = inspect.mock.callCount();
      const next = new AbortController();
      const retry = manager.returnExpired(next.signal);
      await setImmediate();
      next.abort();
      const released = await stoppedBeforeReply(retry);
      const closing = manager.close();
      const closed = await stoppedBeforeReply(closing);
      resume.resolve();
      await Promise.allSettled([pass, retry]);
      await closing;
      await setImmediate();
      assert.equal(stopped, true);
      assert.equal(released, true);
      assert.ok(inspect.mock.callCount() >= calls + 2);
      assert.equal(closed, true);
      assert.equal(get.mock.callCount(), phase === 'catalog' ? 0 : 2);
      assert.equal(resolve.mock.callCount(), 0);
      assert.equal(withdraw.mock.callCount(), 0);
    });
  }
}

for (const method of [
  'getGenesisHash',
  'getEpochInfo',
  'getAccountInfo',
  'getLatestBlockhash',
  'getSignatureStatuses',
] as const) {
  void test(`CLOSING cancellation releases the journal during ${method} and preserves any signed attempt`, async (t) => {
    const rig = await batchRecoveryRig(t);
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const stop = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const local = rig.local.rpc;
    const defer = (
      name: string,
      call: { send(config: { abortSignal: AbortSignal }): Promise<unknown> },
    ) => ({
      send: async (config: { abortSignal: AbortSignal }) => {
        if (
          name === method &&
          (await rig.read()).state === SESSION_STATES.CLOSING
        ) {
          requestSignal = config.abortSignal;
          started.resolve();
          await resume.promise;
        }
        return call.send(config);
      },
    });
    const rpc = withRpc(local, {
      getGenesisHash: () => defer('getGenesisHash', local.getGenesisHash()),
      getEpochInfo: (...args: Parameters<typeof local.getEpochInfo>) =>
        defer('getEpochInfo', local.getEpochInfo(...args)),
      getAccountInfo: (...args: Parameters<typeof local.getAccountInfo>) =>
        defer('getAccountInfo', local.getAccountInfo(...args)),
      getLatestBlockhash: (
        ...args: Parameters<typeof local.getLatestBlockhash>
      ) => defer('getLatestBlockhash', local.getLatestBlockhash(...args)),
      getSignatureStatuses: (
        ...args: Parameters<typeof local.getSignatureStatuses>
      ) => defer('getSignatureStatuses', local.getSignatureStatuses(...args)),
    });
    const sends = rig.financial.vm.sends();
    const result = recoverBatchBuyer({
      ...rig.options,
      rpc,
      signal: stop.signal,
    }).then(
      () => false,
      () => true,
    );
    await Promise.race([started.promise, result]);
    assert.ok(requestSignal);
    const before = await rig.read();
    const sent = method === 'getSignatureStatuses';
    assert.equal(rig.financial.vm.sends(), sends + Number(sent));
    if (sent)
      assert.ok(
        Object.keys(before.pending).some(
          (key) => JSON.parse(before.pending[key]).attempt?.pending,
        ),
      );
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
    assert.equal(rig.financial.vm.sends(), sends + Number(sent));
    assert.deepEqual(await rig.read(), before);
  });
}

for (const retry of [false, true]) {
  void test(`a dispatched ${retry ? 'resubmission' : 'withdrawal'} keeps the lock until its send settles`, async (t) => {
    const rig = await batchRecoveryRig(t);
    if (retry) {
      rig.local.beforeSend(async () => {
        throw new Error('Synthetic dispatch interrupted');
      });
      await rig.recover();
    }
    const started = batchDeferred<void>();
    const resume = batchDeferred<void>();
    rig.local.beforeSend(async () => {
      started.resolve();
      await resume.promise;
    });
    const stop = new AbortController();
    const result = recoverBatchBuyer({
      ...rig.options,
      signal: stop.signal,
    }).then(
      () => false,
      () => true,
    );
    await Promise.race([started.promise, result]);
    const before = await rig.read();
    stop.abort();
    const detached = await Promise.race([
      result.then(() => true),
      delay(100, false),
    ]);
    resume.resolve();
    assert.equal(await result, true);
    assert.equal(detached, false);
    assert.deepEqual(await rig.read(), before);
  });
}
void test('cancelling a confirmation delay leaves the signed withdrawal pending', async (t) => {
  const rig = await batchRecoveryRig(t);
  const started = batchDeferred<void>();
  const resume = batchDeferred<void>();
  const stop = new AbortController();
  const rpc = withRpc(rig.local.rpc, {
    getSignatureStatuses: () => ({ send: async () => ({ value: [null] }) }),
  });
  const result = recoverBatchBuyer({
    ...rig.options,
    rpc,
    signal: stop.signal,
    sleep: async () => {
      started.resolve();
      await resume.promise;
    },
  }).then(
    () => false,
    () => true,
  );
  await Promise.race([started.promise, result]);
  const before = await rig.read();
  stop.abort();
  const stopped = await stoppedBeforeReply(result);
  resume.resolve();
  assert.equal(await result, true);
  assert.equal(stopped, true);
  assert.deepEqual(await rig.read(), before);
});
