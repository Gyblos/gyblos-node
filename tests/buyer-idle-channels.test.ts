import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  idleOpenChannels,
  refundableAtomic,
} from '@gyblos/node/idle-deposit-release';
import { openingFloorAtomic } from '@gyblos/node/session-policy';
import type { BatchPoolEntry } from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import {
  DEPOSIT,
  NOW,
  OPENING,
  QUESTION,
  row,
} from './support/buyer-idle-rows';

const idle = (entries: readonly BatchPoolEntry[], busy: string[] = []) =>
  idleOpenChannels(entries, {
    sellerNodeId: OPENING,
    now: NOW,
    busy: (sellerNodeId) => busy.includes(sellerNodeId),
  }).map((entry) => entry.terms.sellerNodeId);

void test('idle channels are chosen least recently used first, ties by seller id', () => {
  assert.deepEqual(
    idle([
      row('seller-c', { lastActivity: 300 }),
      row('seller-a', { lastActivity: 100 }),
      row('seller-b', { lastActivity: 100 }),
    ]),
    ['seller-a', 'seller-b', 'seller-c'],
  );
});

void test('a channel is never chosen while a request, a reservation, an uncertain payment or a pending state holds it', () => {
  const held = [
    row('in-flight', { requestId: 'request-1' }),
    row('uncertain', { uncertain: true }),
    row('reserved', { reserved: '5000' }),
    row('pending', { pending: true }),
    row('recoverable', { recoverable: true }),
    row('busy-here'),
  ];
  assert.deepEqual(idle(held, ['busy-here']), []);
});

void test('a channel that is opening, closing, closed, unsent, renewing or legacy is never chosen', () => {
  const others = [
    row('opening', { state: SESSION_STATES.OPENING }),
    row('closing', { state: SESSION_STATES.CLOSING }),
    row('closed', { state: SESSION_STATES.CLOSED }),
    row('opening-pending', { openingPending: true }),
    row('not-created', { notCreated: true }),
    row('released', { released: true }),
    row('empty', { empty: true }),
    row('renewing', { ready: false }),
    row('legacy', { legacy: true }),
  ];
  assert.deepEqual(idle(others), []);
});

void test('an expired channel is left to the expiry return, and a channel with nothing to refund is not closed for it', () => {
  assert.deepEqual(
    idle([
      row('expired', { expiresAt: NOW }),
      row('spent-out', { cumulative: DEPOSIT }),
    ]),
    [],
  );
});

void test('the seller being opened keeps its own channel', () => {
  assert.deepEqual(idle([row(OPENING, { lastActivity: 1 })]), []);
});

void test('a channel refunds its unspent deposit', () => {
  assert.equal(
    refundableAtomic(row('seller-a', { cumulative: '728' })),
    999_272n,
  );
});

void test('the opening floor is the minimum deposit or the question reserve, whichever is larger', () => {
  assert.equal(openingFloorAtomic(QUESTION), 20_000n);
  assert.equal(openingFloorAtomic('1000'), 10_000n);
});

void test('a retired channel is never chosen to free a deposit', () => {
  const chosen = idleOpenChannels([row('seller-a')], {
    sellerNodeId: OPENING,
    now: NOW,
    busy: () => false,
    retired: () => true,
  }).map((entry) => entry.terms.sellerNodeId);
  assert.deepEqual(chosen, []);
});
