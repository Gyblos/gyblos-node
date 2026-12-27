import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as adapter from '@gyblos/transport-iroh/endpoint';

import { endpoint } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

function listener(initial: boolean) {
  const relay = 'https://relay.example.com';
  let stopped = 0;
  let checks = 0;
  let announce: ((urls: string[]) => void) | undefined;
  const address = {
    relayUrl: () => {
      checks++;
      return initial ? relay : null;
    },
  };
  return {
    addr: () => address,
    watchHomeRelay(next: (urls: string[]) => void) {
      announce = next;
      return {
        async stop() {
          stopped++;
        },
      };
    },
    announce: (available: boolean) => announce?.(available ? [relay] : []),
    native: (error: Error | null) => {
      assert.ok(announce);
      Reflect.apply(announce, undefined, [error, [relay]]);
    },
    stopped: () => stopped,
    checks: () => checks,
  };
}

void test('seller sees an already selected Iroh relay and releases the readiness subscription', async () => {
  const ready = listener(true);
  await adapter.waitForHomeRelay(ready, 100);
  assert.equal(ready.stopped(), 1);
  assert.equal(ready.checks(), 1);
});

void test('seller waits through empty relay updates until a relay is connected', async () => {
  const waiting = listener(false);
  const ready = adapter.waitForHomeRelay(waiting, 1000);
  waiting.announce(false);
  await Promise.resolve();
  assert.equal(waiting.stopped(), 0);
  waiting.announce(true);
  await ready;
  assert.equal(waiting.stopped(), 1);
});

void test('relay readiness accepts the native error-first callback only after a successful update', async () => {
  const waiting = listener(false);
  const operation = adapter.waitForHomeRelay(waiting, 100);
  waiting.native(new Error('synthetic relay error'));
  await Promise.resolve();
  assert.equal(waiting.stopped(), 0);
  waiting.native(null);
  await operation;
  assert.equal(waiting.stopped(), 1);
});

void test('relay timeout keeps its original outcome and reports a failed release separately', async () => {
  const waiting = listener(false);
  let cleanup = 0;
  const relay = {
    ...waiting,
    watchHomeRelay: () => ({
      async stop() {
        throw new Error('synthetic cleanup failure');
      },
    }),
  };
  await assert.rejects(
    adapter.waitForHomeRelay(relay, 10, () => {
      cleanup++;
    }),
    /deadline/i,
  );
  assert.equal(cleanup, 1);
});

void test('relay timeout cancels the watcher before handing the seller back to HTTPS', async () => {
  const waiting = listener(false);
  await assert.rejects(adapter.waitForHomeRelay(waiting, 20), /deadline/i);
  assert.equal(waiting.stopped(), 1);
  waiting.announce(true);
  assert.equal(waiting.stopped(), 1);
});

void test(
  'a native Iroh seller with no relays can close after its startup deadline',
  NATIVE_TEST_OPTIONS,
  async () => {
    const local = await endpoint();
    try {
      await assert.rejects(adapter.waitForHomeRelay(local, 35), /deadline/i);
    } finally {
      await local.close();
    }
  },
);
