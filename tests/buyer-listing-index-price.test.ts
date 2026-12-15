import assert from 'node:assert/strict';
import test from 'node:test';

import { guardedSelect } from '@gyblos/buyer/confirmed-listing';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { paidRig } from './support/paid-predispatch-rig';

void test('a selected winner carries the index listing of its seller and model, so the first paid question can record that price', async (t) => {
  const rig = await paidRig(t);
  const winner = await rig.select();
  const model = rig.catalog.models.find(
    (entry) => entry.modelId === winner.quote.offer.selection.modelId,
  );
  assert.ok(model, 'the winner quotes a model of the indexed seller');
  assert.deepEqual(winner.listed, [
    {
      owner: rig.catalog.owner,
      nodeId: rig.nodeId,
      modelId: model.modelId,
      variant: model.variant,
      quantization: model.quantization,
      contextTokens: model.contextTokens,
      inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
      outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
    },
  ]);
});

void test('a paid question through the real selector records the index price, then is refused above it', async (t) => {
  const rig = await paidRig(t);
  const recorded: ConfirmedListing[] = [];
  const first = guardedSelect(rig.select, {
    accept: false,
    pinned: true,
    read: async () => [],
    record: async (listing) => {
      recorded.push(listing);
    },
    held: new Map(),
  });
  await first();
  assert.equal(recorded.length, 1);
  const [listing] = recorded;
  assert.ok(listing, 'the first paid question records the confirmed listing');
  assert.equal(listing.nodeId, rig.nodeId);
  const lowered: ConfirmedListing = {
    ...listing,
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
  };
  const second = guardedSelect(rig.select, {
    accept: false,
    pinned: true,
    read: async () => [lowered],
    record: async () => undefined,
    held: new Map(),
  });
  await assert.rejects(
    second(),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.PRICE_CHANGED,
  );
});
