import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { batchDeferred } from './support/batch-deferred';
import { managedTransport } from './support/gateway-buyer-transport';
import { guestAccount, paidInput } from './support/gateway-managed';
import { NATIVE_CAPABILITY, waitFor } from './support/native-runtime';

for (const mode of ['https', 'iroh', 'both'] as const) {
  void test(
    'a model with two slots serves two simultaneous paid requests on one channel via ' +
      mode,
    { skip: mode === 'https' ? false : NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const gate = batchDeferred<void>();
      let entries = 0;
      const fixture = await managedTransport(t, mode, 'ollama', undefined, {
        width: 2,
        enter() {
          entries++;
          return gate.promise;
        },
      });
      const deadline = AbortSignal.timeout(15000);
      const started: Promise<Response>[] = [];
      const results: Response[] = [];
      const watch = (call: Promise<Response>) =>
        call.then((reply) => {
          results.push(reply);
          return reply;
        });
      try {
        started.push(watch(fixture.ask(16, deadline)));
        await waitFor(
          () => entries === 1 || results.length > 0,
          10000,
          'first engine entry',
        );
        assert.equal(
          results.length,
          0,
          'first request ended before generation',
        );
        started.push(watch(fixture.ask(16, deadline)));
        await waitFor(
          () => entries === 2 || results.length > 0,
          5000,
          'concurrent engine entry',
        );
        assert.equal(
          entries,
          2,
          'second request returned ' + results[0]?.status,
        );
        assert.equal(fixture.sent(), 1);
      } finally {
        gate.resolve();
        await Promise.allSettled(started);
      }
      for (const reply of await Promise.all(started)) {
        assert.equal(reply.status, 200, await reply.clone().text());
        await reply.text();
      }
      assert.equal(fixture.generationCount(), 2);
      const pool = await inspectBatchPool(batchPoolPathsIn(process.env));
      assert.equal(pool.length, 1);
      assert.equal(pool[0]?.stored?.snapshot.reservedAtomic, '0');
      assert.equal(fixture.sent(), 1);
      fixture.verifyTransport();
    },
  );
}

for (const width of [2, 4])
  void test(
    'C02 Gateway opens one channel for ' + width + ' simultaneous keys',
    async (t) => {
      const gate = batchDeferred<void>();
      let entries = 0;
      const { gateway, sent, generationCount } = await managedTransport(
        t,
        'https',
        'ollama',
        undefined,
        {
          width,
          enter() {
            entries++;
            if (entries === width) gate.resolve();
            return gate.promise;
          },
        },
      );
      const accounts = [gateway.cookie];
      if (width > 2) accounts.push(await guestAccount(gateway));
      const keys = [];
      for (const account of accounts)
        for (let i = 0; i < 2; i++)
          keys.push((await gateway.issue(true, account)).secret);
      let expired = false;
      const timeout = setTimeout(() => {
        expired = true;
        gate.resolve();
      }, 6000);
      const pending = keys.map((key) =>
        gateway.post(key, { ...paidInput, max_tokens: 8 }),
      );
      try {
        const replies = await Promise.all(pending);
        assert.deepEqual(
          replies.map((r) => r.status),
          keys.map(() => 200),
        );
        assert.equal(expired, false, 'serial execution');
        assert.equal(entries, width);
        assert.equal(sent(), 1);
        assert.equal(generationCount(), width);
        for (const account of accounts) {
          assert.equal((await gateway.balance(account)).heldMicros, 0);
          assert.equal(
            (await gateway.entries(account)).filter(
              (entry) => entry.kind === 'capture',
            ).length,
            2,
          );
        }
      } finally {
        clearTimeout(timeout);
        gate.resolve();
        await Promise.allSettled(pending);
      }
    },
  );
