import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSerialRunner } from '@gyblos/desktop/serial-run';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

void test('a user action waits for an in-flight poll instead of dropping', async () => {
  const order: string[] = [];
  const gate = deferred<string>();
  const execute = async (input: { action: string }) => {
    order.push('start-' + input.action);
    if (input.action === 'status') await gate.promise;
    order.push('end-' + input.action);
    return input.action;
  };
  const run = createSerialRunner(execute, (input) => input.action === 'status');
  const poll = run({ action: 'status' });
  const created = run({ action: 'create' });
  assert.notEqual(created, null, 'the create action must not be dropped');
  gate.resolve('done');
  assert.equal(await created, 'create');
  await poll;
  assert.deepEqual(order, [
    'start-status',
    'end-status',
    'start-create',
    'end-create',
  ]);
});

void test('a redundant status poll skips while work is in flight', async () => {
  const order: string[] = [];
  const gate = deferred<string>();
  const execute = async (input: { action: string }) => {
    order.push(input.action);
    await gate.promise;
    return input.action;
  };
  const run = createSerialRunner(execute, (input) => input.action === 'status');
  const first = run({ action: 'status' });
  const skipped = run({ action: 'status' });
  assert.equal(skipped, null);
  gate.resolve('done');
  await first;
  assert.deepEqual(order, ['status']);
});

void test('a failing action does not wedge the queue', async () => {
  const execute = async (input: { action: string }) => {
    if (input.action === 'create') throw new Error('boom');
    return input.action;
  };
  const run = createSerialRunner(execute, () => false);
  await assert.rejects(run({ action: 'create' }) as Promise<unknown>);
  assert.equal(await run({ action: 'status' }), 'status');
});
