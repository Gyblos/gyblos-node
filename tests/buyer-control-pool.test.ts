import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { controlRouteKey, createControlPool } from '@gyblos/buyer/control-pool';
import type { ControlTransport } from '@gyblos/transport-iroh/control-client';

function transport(
  name: string,
  closed: string[],
  idleSince: () => number | null = () => performance.now(),
) {
  const settled: string[] = [];
  const value = {
    name,
    idleSince,
    close: async () => {
      closed.push(name);
    },
    settled: async () => {
      settled.push(name);
    },
  } as unknown as ControlTransport;
  return Object.assign(value, { settledCalls: settled });
}

const seller = {
  owner: 'owner-a',
  nodeId: 'a'.repeat(64),
  relayUrl: null,
  directAddresses: ['127.0.0.1:4433'],
};

void test('an empty pool hands out nothing', () => {
  const pool = createControlPool(1000, 4);
  assert.equal(pool.take('route'), undefined);
});

void test('a given transport is taken once and then no longer pooled', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 4);
  const first = transport('first', closed);
  await pool.give('route', first);
  assert.equal(pool.take('route'), first);
  assert.equal(pool.take('route'), undefined);
  assert.deepEqual(closed, []);
});

void test('a transport nobody takes within the idle bound is closed', async () => {
  const closed: string[] = [];
  const pool = createControlPool(10, 4);
  await pool.give('route', transport('idle', closed));
  await delay(60);
  assert.deepEqual(closed, ['idle']);
  assert.equal(pool.take('route'), undefined);
});

void test('a transport with a dial or exchange in flight is closed and settled, never pooled', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 4);
  const busy = transport('busy', closed, () => null);
  await pool.give('route', busy);
  assert.deepEqual(closed, ['busy']);
  assert.deepEqual(busy.settledCalls, ['busy']);
  assert.equal(pool.take('route'), undefined);
});

void test('idle time counts from the last exchange, not from the release', async () => {
  const closed: string[] = [];
  const pool = createControlPool(60, 4);
  await pool.give(
    'stale',
    transport('stale', closed, () => performance.now() - 60),
  );
  assert.deepEqual(closed, ['stale']);
  assert.equal(pool.take('stale'), undefined);
  await pool.give(
    'late',
    transport('late', closed, () => performance.now() - 50),
  );
  await delay(30);
  assert.deepEqual(closed, ['stale', 'late']);
  assert.equal(pool.take('late'), undefined);
});

void test('a newer transport for a route replaces the older idle one', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 4);
  await pool.give('route', transport('older', closed));
  const newer = transport('newer', closed);
  await pool.give('route', newer);
  assert.deepEqual(closed, ['older']);
  assert.equal(pool.take('route'), newer);
});

void test('the pool holds at most its capacity of idle transports', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 1);
  await pool.give('one', transport('one', closed));
  await pool.give('two', transport('two', closed));
  assert.deepEqual(closed, ['two']);
  assert.notEqual(pool.take('one'), undefined);
});

void test('a route is identified by the seller address and the relay mode', () => {
  const base = controlRouteKey(seller, false);
  assert.equal(base, controlRouteKey({ ...seller }, false));
  assert.notEqual(base, controlRouteKey(seller, true));
  assert.notEqual(
    base,
    controlRouteKey({ ...seller, directAddresses: ['127.0.0.1:4434'] }, false),
  );
  assert.notEqual(
    base,
    controlRouteKey({ ...seller, relayUrl: 'https://relay.example' }, false),
  );
});
