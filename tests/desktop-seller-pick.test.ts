import assert from 'node:assert/strict';
import test from 'node:test';

import {
  picksUnseen,
  SELLER_STRATEGY,
  sellerMemory,
  sellerPick,
  shownModels,
  turnedPaid,
} from '@gyblos/desktop/seller-pick';

const free = { id: 'free', free: true };
const paid = { id: 'paid', free: false };
const { CHEAPEST, AUTO } = SELLER_STRATEGY;

void test('the cheapest choice never turns from a free offer into a paid one', () => {
  const pick = { offerId: '', strategy: CHEAPEST };
  assert.deepEqual(sellerPick([free, paid], free, pick, true), {
    manual: undefined,
    choice: free,
    expired: false,
  });
  assert.deepEqual(sellerPick([paid], paid, pick, true), {
    manual: undefined,
    choice: undefined,
    expired: true,
  });
});

void test('a paid offer is chosen only when it was already paid or was picked by hand', () => {
  const byRate = { offerId: '', strategy: CHEAPEST };
  const byHand = { offerId: 'paid', strategy: CHEAPEST };
  assert.equal(sellerPick([paid], paid, byRate, false).choice, paid);
  assert.equal(sellerPick([paid], paid, byHand, true).choice, paid);
  const lost = { offerId: 'free', strategy: AUTO };
  const gone = sellerPick([paid], paid, lost, true);
  assert.deepEqual([gone.choice, gone.expired], [undefined, true]);
});

void test('the sellers window keeps the choice and the free offer while its list is empty', () => {
  const opening = { offerId: '', strategy: CHEAPEST };
  const inUse = { offerId: 'paid', strategy: AUTO };
  const waiting = sellerMemory({ freeShown: false }, undefined, opening);
  assert.deepEqual(waiting, { pick: undefined, freeShown: false });
  const shown = sellerMemory(waiting, free, opening);
  const empty = sellerMemory(shown, undefined, inUse);
  const after = sellerMemory(empty, paid, inUse);
  assert.deepEqual(after, { pick: opening, freeShown: true });
  assert.ok(after.pick);
  const back = sellerPick([paid], paid, after.pick, after.freeShown);
  assert.deepEqual([back.choice, back.expired], [undefined, true]);
});

const group = (
  name: string,
  offers: readonly { free: boolean }[],
  choosesSeller = offers.length > 1,
) => ({ name, offers, choosesSeller });

void test('the menu remembers what each model showed since it opened', () => {
  const both = shownModels(undefined, 1, [
    group('a', [paid, free]),
    group('b', [paid, paid]),
  ]);
  const later = [group('a', [paid]), group('b', [paid, paid])] as const;
  const after = shownModels(both, 1, later);
  assert.equal(turnedPaid(after, later[0]), true);
  assert.equal(turnedPaid(after, later[1]), false);
  assert.equal(picksUnseen(after, later[0]), true);
});

void test('a model that was free only for a moment is not picked as paid', () => {
  const states = [[paid], [free], [paid]].map((offers) => group('a', offers));
  let shown = shownModels(undefined, 1, []);
  for (const state of states) shown = shownModels(shown, 1, [state]);
  assert.equal(picksUnseen(shown, states[2]!), true);
  const empty = shownModels(shown, 1, []);
  assert.equal(
    picksUnseen(shownModels(empty, 1, [states[2]!]), states[2]!),
    true,
  );
});

void test('a row that opened a list of sellers never becomes a paid pick', () => {
  const before = shownModels(undefined, 1, [group('a', [paid, paid])]);
  const single = group('a', [paid]);
  assert.equal(picksUnseen(shownModels(before, 1, [single]), single), true);
});

void test('opening the menu again shows the current offers and allows the pick', () => {
  const before = shownModels(undefined, 1, [group('a', [free])]);
  const single = group('a', [paid]);
  const reopened = shownModels(before, 2, [single]);
  assert.equal(picksUnseen(reopened, single), false);
  assert.equal(turnedPaid(reopened, single), false);
  const stillFree = group('a', [free]);
  assert.equal(
    picksUnseen(shownModels(before, 1, [stillFree]), stillFree),
    false,
  );
});
