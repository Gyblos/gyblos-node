// Real TCP streams and financial ports enforce a duplex checkpoint handshake without prompt retries.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionCheckpoint } from '@gyblos/protocol/session-blocks';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { blockTransportFixture as fixture } from './support/batch-block-transport';
import { batchDeferred } from './support/batch-deferred';
import { within } from './support/test-deadline';

void test('two response blocks share one duplex execution and approve only the verified total', async (t) => {
  const f = await fixture(t);
  const response = await f.execute();
  assert.ok(response.result && 'value' in response.result);
  assert.equal(response.result.value.text, 'a b');
  assert.equal(f.calls(), 1);
  assert.equal(f.prepared.length, 2);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '40');
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.deepEqual(f.f.calls, ['deposit']);
});
void test('block cancellation drains owned work without waiting for a stalled text consumer', async (t) => {
  const f = await fixture(t);
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  const controller = new AbortController();
  const running = f.execute(controller.signal, async () => {
    entered.resolve();
    await release.promise;
  });
  const rejected = assert.rejects(running, {
    code: PAID_EXECUTION_CODES.CANCELLED,
  });
  try {
    await entered.promise;
    controller.abort();
    await rejected;
    await within(f.client.settled(), 1000);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '24');
    assert.equal(f.calls(), 1);
  } finally {
    release.resolve();
  }
});
void test('block cancellation still drains a financial approval already in flight before releasing ownership', async (t) => {
  const f = await fixture(t);
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  f.approve(async () => {
    entered.resolve();
    await release.promise;
  });
  const controller = new AbortController();
  const running = f.execute(controller.signal);
  const rejected = assert.rejects(running, {
    code: PAID_EXECUTION_CODES.CANCELLED,
  });
  let drained = false;
  try {
    await entered.promise;
    controller.abort();
    await rejected;
    const finishing = f.client.settled().then(() => {
      drained = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(drained, false);
    release.resolve();
    await finishing;
    assert.equal(drained, true);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
  } finally {
    release.resolve();
  }
});
void test('a crossed request, inflated usage or wrong cumulative amount never reaches buyer signing', async (t) => {
  const changes = [
    (value: SessionCheckpoint) => ({
      ...value,
      requestId: 'ff'.repeat(16),
      bill: { ...value.bill, requestId: 'ff'.repeat(16) },
    }),
    (value: SessionCheckpoint) => ({
      ...value,
      usage: { ...value.usage, outputTokens: 11 },
    }),
    (value: SessionCheckpoint) => ({
      ...value,
      bill: { ...value.bill, cumulativeAtomic: '25' },
    }),
  ];
  for (const mutate of changes) {
    const f = await fixture(t);
    f.mutate(mutate);
    let signatures = 0;
    f.approve(async () => {
      signatures++;
    });
    await assert.rejects(f.execute());
    assert.equal(signatures, 0);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
    assert.equal(f.prepared.length, 1);
  }
});
void test('cancellation while verification is pending cannot publish a late approval or second block', async (t) => {
  const f = await fixture(t);
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  const verify = f.blockClient.verification.verify;
  let signatures = 0;
  f.blockClient.verification.verify = async (...args) => {
    entered.resolve();
    await release.promise;
    return verify(...args);
  };
  f.approve(async () => {
    signatures++;
  });
  const controller = new AbortController();
  const running = f.execute(controller.signal);
  const rejected = assert.rejects(running, {
    code: PAID_EXECUTION_CODES.CANCELLED,
  });
  await entered.promise;
  controller.abort();
  await rejected;
  release.resolve();
  await f.client.settled();
  assert.equal(signatures, 0);
  assert.equal(f.prepared.length, 1);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
});
void test('terminal tool calls outside the requested allowlist are paid but never delivered', async (t) => {
  const f = await fixture(t);
  let signatures = 0;
  f.approve(async () => {
    signatures++;
  });
  f.mutate((value) =>
    value.terminal
      ? {
          ...value,
          terminal: {
            ...value.terminal,
            finishReason: TOOL_CALLS_DONE,
            toolCalls: [
              { id: 'synthetic', name: 'unoffered', arguments: '{}' },
            ],
          },
        }
      : value,
  );
  await assert.rejects(f.execute(), { code: SESSION_CODES.INVALID });
  assert.equal(signatures, 2);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '40');
  assert.ok(!f.events.includes('delta:b'));
  assert.equal(f.calls(), 1);
});
void test('the seller cannot publish the next block before the first approval and durable acceptance', async (t) => {
  const f = await fixture(t);
  const entered = batchDeferred<void>();
  const release = batchDeferred<void>();
  f.approve(async (intent) => {
    if (intent.index === 0) {
      entered.resolve();
      await release.promise;
    }
  });
  const running = f.execute();
  void running.catch(() => {});
  try {
    await Promise.race([
      entered.promise,
      running.then(() => {
        throw new Error('execution ended before approval');
      }),
    ]);
    assert.equal(f.prepared.length, 1);
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, '0');
  } finally {
    release.resolve();
  }
  await running;
  assert.equal(f.prepared.length, 2);
  assert.equal(f.calls(), 1);
});
