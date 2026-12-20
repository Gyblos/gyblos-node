import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { recoverBatchBuyer } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { batchRecoveryRig } from './support/batch-recovery';

type Request = { method: string; params: unknown[]; id: string };

async function httpRecovery(t: TestContext) {
  const rig = await batchRecoveryRig(t);
  const { rpc, ...options } = rig.options;
  const methods: string[] = [];
  const wires: string[] = [];
  const started = batchDeferred<void>();
  const resume = batchDeferred<void>();
  let suspended: string | undefined;
  let reject = false;
  let throttle = false;
  let signal: AbortSignal | null | undefined;
  const synthetic = 'https://synthetic.invalid';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, synthetic);
    const { method, id, params }: Request = JSON.parse(String(init.body));
    methods.push(method);
    if (method === 'sendTransaction') {
      assert.equal(typeof params[0], 'string');
      wires.push(String(params[0]));
      if (throttle) {
        throttle = false;
        return new Response(null, {
          status: 429,
          headers: { 'retry-after': '0' },
        });
      }
    }
    if (method === suspended) {
      suspended = undefined;
      signal = init.signal;
      started.resolve();
      await resume.promise;
      if (reject) throw new Error('private synthetic reply');
    }
    const callback = Reflect.get(rpc, method);
    assert.ok(typeof callback === 'function');
    const args = params ?? [];
    const configIndex = method === 'getEpochInfo' ? 0 : 1;
    if (
      [
        'getEpochInfo',
        'getAccountInfo',
        'getTransaction',
        'getSignaturesForAddress',
      ].includes(method)
    ) {
      const config = args[configIndex] ?? {};
      assert.ok(typeof config === 'object' && !Array.isArray(config));
      args[configIndex] = { commitment: 'finalized', ...config };
    }
    const call: unknown = Reflect.apply(callback, rpc, args);
    assert.ok(
      call &&
        typeof call === 'object' &&
        'send' in call &&
        typeof call.send === 'function',
    );
    const result: unknown = await call.send();
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id, result }, (_key, item: unknown) =>
        typeof item === 'bigint' ? Number(item) : item,
      ),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  return {
    ...rig,
    methods,
    wires,
    started,
    resume,
    signal: () => signal,
    run: (signal?: AbortSignal) =>
      recoverBatchBuyer({ ...options, rpcUrl: synthetic, signal }),
    suspend(method: string, failing = false, limited = false) {
      suspended = method;
      reject = failing;
      throttle = limited;
    },
  };
}

for (const retry of [false, true]) {
  for (const failure of [false, true]) {
    void test(`HTTP ${retry ? 'resubmission' : 'withdrawal'} holds the lock until an uncooperative fetch ${failure ? 'rejects' : 'resolves'}`, async (t) => {
      const rig = await httpRecovery(t);
      const sends = rig.financial.vm.sends();
      if (retry) {
        rig.local.beforeSend(async () => {
          throw new Error('Synthetic interrupted dispatch');
        });
        const prior = await rig.run();
        assert.equal(prior?.confirmed, false);
        rig.local.beforeSend(async () => {});
      }
      rig.suspend('sendTransaction', failure, failure);
      const stop = new AbortController();
      const result = rig.run(stop.signal).then(
        () => false,
        () => true,
      );
      await Promise.race([rig.started.promise, result]);
      assert.ok(rig.signal(), rig.methods.join(','));
      const before = await rig.read();
      assert.equal(before.state, SESSION_STATES.CLOSING);
      assert.ok(
        Object.keys(before.pending).some(
          (key) => JSON.parse(before.pending[key]).attempt?.pending,
        ),
      );
      stop.abort();
      const detached = await Promise.race([
        result.then(() => true),
        delay(150, false),
      ]);
      const calls = rig.methods.length;
      const concurrent = await rig.run().then(
        () => true,
        () => false,
      );
      const reads = rig.methods.length - calls;
      const count = rig.wires.length;
      rig.resume.resolve();
      assert.equal(await result, true);
      assert.ok(rig.signal()?.aborted);
      assert.deepEqual(
        { detached, concurrent, reads, count },
        {
          detached: false,
          concurrent: false,
          reads: 0,
          count: 1 + Number(retry) + Number(failure),
        },
      );
      assert.equal(rig.wires.length, count);
      assert.equal(new Set(rig.wires).size, 1);
      assert.equal(rig.financial.vm.sends(), sends + Number(!failure));
      assert.deepEqual(await rig.read(), before);
      if (!failure) {
        assert.equal((await rig.run())?.confirmed, true);
        assert.equal(rig.wires.length, count);
      }
    });
  }
}

void test('HTTP cancellation during a blockhash read releases the journal without a late withdrawal', async (t) => {
  const rig = await httpRecovery(t);
  rig.suspend('getLatestBlockhash');
  const stop = new AbortController();
  const result = rig.run(stop.signal).then(
    () => false,
    () => true,
  );
  await Promise.race([rig.started.promise, result]);
  assert.ok(rig.signal(), rig.methods.join(','));
  const before = await rig.read();
  stop.abort();
  const stopped = await Promise.race([result, delay(750, false)]);
  rig.resume.resolve();
  await result;
  assert.ok(stopped);
  assert.ok(rig.signal()?.aborted);
  assert.deepEqual(await rig.read(), before);
  assert.equal(rig.wires.length, 0);
});
