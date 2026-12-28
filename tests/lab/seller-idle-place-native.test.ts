import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { idlePlaces, PLACE_DEPOSIT } from '../support/idle-places';

const PLACES = BATCH_SESSION_DEFAULTS.maxSessions;
const CHARGED = 40n;
const OLDEST = 5;

void test('a full seller closes the channel that has been quiet the longest to serve a new buyer, and returns the exact rest', async (t) => {
  const places = await idlePlaces(t, PLACES, 1);
  const { rig } = places;
  const order = [
    OLDEST,
    ...Array.from({ length: PLACES }, (_, index) => index).filter(
      (index) => index !== OLDEST,
    ),
  ];
  for (const index of order) {
    await (await places.occupy(index, String(CHARGED))).dispose();
    places.advance(0.1);
  }
  places.advance(11);
  const host = await places.start();
  const sends = rig.vm.sends();
  const { buyer } = rig.buyers[OLDEST]!.terms;
  const held = await rig.vm.balance(buyer);
  await places.refusedAsFull(host, PLACES);
  await places.admitted(host, PLACES);
  assert.deepEqual(
    (await places.states()).slice(0, PLACES),
    Array.from({ length: PLACES }, (_, index) =>
      index === OLDEST ? SESSION_STATES.CLOSED : SESSION_STATES.OPEN,
    ),
  );
  assert.equal(
    (await rig.vm.balance(buyer)) - held,
    PLACE_DEPOSIT - CHARGED,
    'the buyer gets back everything it did not spend',
  );
  assert.equal(rig.vm.sends(), sends + 1, 'one close, one transaction');
});
