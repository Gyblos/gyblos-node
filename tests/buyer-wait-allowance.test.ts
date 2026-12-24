import assert from 'node:assert/strict';
import test from 'node:test';

import { busyWait, patientWait } from '@gyblos/buyer/busy-wait';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';

const WAIT_MS = 600_000;
const LIMIT_MS = 42_000;

void test("a wait for this buyer's own question does not shorten the wait for a seller's limit", async () => {
  let clock = 0;
  const wait = busyWait(parseBuyerRoutingPolicy(undefined), {
    now: () => clock,
    pause: async (ms) => void (clock += ms),
  });
  clock = WAIT_MS / 2;
  wait.extend(clock);
  wait.limited(LIMIT_MS);
  const { signal } = new AbortController();
  assert.equal(await wait.turn(new Error('synthetic limit'), signal), true);
  assert.equal(clock, WAIT_MS / 2 + LIMIT_MS);
});

void test('every wait for a seller asks what is left of the ten minutes and takes its time from it', async () => {
  let left = LIMIT_MS;
  const spent: number[] = [];
  const allowance = {
    left: () => left,
    spend: (ms: number) => void spent.push(ms),
  };
  const wait = patientWait({}, { dispatch: { allowance } });
  wait.limited(LIMIT_MS / 2);
  assert.equal(wait.open(), true);
  left = LIMIT_MS / 4;
  assert.equal(wait.open(), false);
  left = LIMIT_MS;
  wait.limited(1);
  const { signal } = new AbortController();
  assert.equal(await wait.turn(new Error('synthetic limit'), signal), true);
  assert.equal(spent.length, 1);
  assert.ok(spent[0]! > 0);
});
