import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { controlRouteKey, createControlPool } from '@gyblos/buyer/control-pool';
import type { ControlTransport } from '@gyblos/transport-iroh/control-client';

function transport(name: string, closed: string[]) {
  return {
    name,
    close: async () => {
      closed.push(name);
    },
  } as unknown as ControlTransport;
}

const seller = {
  owner: 'owner-a',
  nodeId: 'a'.repeat(64),
  relayUrl: null,
  directAddresses: ['127.0.0.1:4433'],
};

void test('an empty pool hands out nothing', async () => {
  const pool = createControlPool(1000, 4);
  assert.equal(pool.take('route'), undefined);
  await pool.close();
});

void test('a given transport is taken once and then no longer pooled', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 4);
  const first = transport('first', closed);
  await pool.give('route', first);
  assert.equal(pool.take('route'), first);
  assert.equal(pool.take('route'), undefined);
  await pool.close();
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

void test('a second transport for a route already pooled is closed and the first is kept', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 4);
  const kept = transport('kept', closed);
  await pool.give('route', kept);
  await pool.give('route', transport('extra', closed));
  assert.deepEqual(closed, ['extra']);
  assert.equal(pool.take('route'), kept);
  await pool.close();
});

void test('the pool holds at most its capacity of idle transports', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 1);
  await pool.give('one', transport('one', closed));
  await pool.give('two', transport('two', closed));
  assert.deepEqual(closed, ['two']);
  assert.notEqual(pool.take('one'), undefined);
});

void test('closing the pool closes every idle transport', async () => {
  const closed: string[] = [];
  const pool = createControlPool(1000, 4);
  await pool.give('one', transport('one', closed));
  await pool.give('two', transport('two', closed));
  await pool.close();
  assert.deepEqual(closed.sort(), ['one', 'two']);
  assert.equal(pool.take('one'), undefined);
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
