import assert from 'node:assert/strict';
import { test } from 'node:test';

import { recoverBatchBuyer } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchRecoveryRig } from './support/batch-recovery';
import { withRpc } from './support/unsent-opening';

for (const point of ['send', 'confirmation']) {
  void test(`a cancelled ${point} leaves one signed attempt pending until independently finalized`, async (t) => {
    const rig = await batchRecoveryRig(t);
    const stop = new AbortController();
    const sent = batchDeferred<void>();
    const resume = batchDeferred<void>();
    const local = rig.local.rpc;
    const sends = rig.financial.vm.sends();
    let dispatched = 0;
    let signal: AbortSignal | undefined;
    const suspend = async (config: { abortSignal: AbortSignal }) => {
      signal = config.abortSignal;
      sent.resolve();
      await resume.promise;
      config.abortSignal.throwIfAborted();
    };
    const rpc = withRpc(local, {
      sendTransaction: (...args: Parameters<typeof local.sendTransaction>) => ({
        send: async (config: { abortSignal: AbortSignal }) => {
          dispatched++;
          const signature = await local.sendTransaction(...args).send(config);
          if (point === 'send') await suspend(config);
          return signature;
        },
      }),
      getSignatureStatuses: (
        ...args: Parameters<typeof local.getSignatureStatuses>
      ) => ({
        send: async (config: { abortSignal: AbortSignal }) => {
          if (point === 'confirmation') await suspend(config);
          return local.getSignatureStatuses(...args).send(config);
        },
      }),
    });
    const recovery = recoverBatchBuyer({
      ...rig.options,
      rpc,
      signal: stop.signal,
    });
    const rejected = assert.rejects(recovery);
    await Promise.race([sent.promise, rejected]);
    const before = await rig.read();
    stop.abort();
    resume.resolve();
    await rejected;
    assert.ok(signal?.aborted);
    assert.equal(before.state, SESSION_STATES.CLOSING);
    const key = Object.keys(before.pending).find(
      (key) => JSON.parse(before.pending[key]).attempt?.pending,
    );
    assert.ok(key);
    const { attempt } = JSON.parse(before.pending[key]);
    assert.deepEqual(await rig.read(), before);
    await assert.rejects(
      recoverBatchBuyer({ ...rig.options, rpc, signal: stop.signal }),
    );
    const provisional = withRpc(rpc, {
      getSignatureStatuses: () => ({
        send: async () => ({
          context: { slot: rig.financial.vm.slot() },
          value: [
            {
              err: null,
              confirmationStatus: 'confirmed',
              slot: rig.financial.vm.slot(),
            },
          ],
        }),
      }),
    });
    const unresolved = await recoverBatchBuyer({
      ...rig.options,
      rpc: provisional,
    });
    assert.equal(unresolved?.confirmed, false);
    assert.equal(unresolved?.transaction, attempt.transaction);
    assert.deepEqual(await rig.read(), before);
    const settled = await rig.recover();
    assert.equal(settled?.confirmed, true);
    assert.equal(settled?.transaction, attempt.transaction);
    assert.equal(dispatched, 1);
    assert.equal(rig.financial.vm.sends(), sends + 1);
  });
}

void test('an ambiguous finalized status cannot retire a pending signed attempt after a lost reply', async (t) => {
  const rig = await batchRecoveryRig(t);
  rig.local.loseSendReply(true);
  await rig.recover();
  const before = await rig.read();
  const sends = rig.financial.vm.sends();
  for (const err of [{ unknown: true }, 'unknown']) {
    const rpc = withRpc(rig.local.rpc, {
      getSignatureStatuses: () => ({
        send: async () => ({
          context: { slot: rig.financial.vm.slot() },
          value: [
            {
              err,
              confirmationStatus: 'finalized',
              slot: rig.financial.vm.slot(),
            },
          ],
        }),
      }),
    });
    await assert.rejects(recoverBatchBuyer({ ...rig.options, rpc }));
    assert.deepEqual(await rig.read(), before);
    assert.equal(rig.financial.vm.sends(), sends);
  }
});
