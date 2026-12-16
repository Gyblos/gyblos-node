import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
  settleConfirmedListing,
  type PriceDrop,
} from '@gyblos/buyer/confirmed-listing';
import { LISTING_RECORD } from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const OWNER = 'owner-a';
const NODE = 'node-a';
const MODEL = 'model-a';

function confirmed(
  input: string,
  output: string,
  nodeId = NODE,
): ConfirmedListing {
  return {
    owner: OWNER,
    nodeId,
    modelId: MODEL,
    inputAtomicPerMtok: input,
    outputAtomicPerMtok: output,
  };
}

function winner(input: string, output: string, nodeId = NODE) {
  return {
    nodeId,
    quote: {
      offer: {
        owner: OWNER,
        nodeId,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
      },
    },
  };
}

function guardFor(
  initial: readonly ConfirmedListing[],
  options: { accept?: boolean; pinned?: string; failWrite?: boolean } = {},
) {
  const recorded: ConfirmedListing[] = [];
  const drops: PriceDrop[] = [];
  const guard = listingGuardFor(
    {
      readListings: async () => initial,
      recordListing: async (listing: ConfirmedListing) => {
        if (options.failWrite) throw new Error('store unavailable');
        recorded.push(listing);
        return LISTING_RECORD.REPLACED;
      },
      acceptPriceChange: options.accept ?? true,
      onPriceDrop: (drop: PriceDrop) => {
        drops.push(drop);
      },
    },
    options.pinned,
    '1000',
    undefined,
  );
  assert.ok(guard);
  return { guard, recorded, drops };
}

void test('a price drop is reported once, when the paid question has been sent', async () => {
  const { guard, drops } = guardFor([confirmed('100', '200')], {
    pinned: NODE,
    accept: false,
  });
  const won = winner('80', '150');
  await guardConfirmedListing(guard, won);
  await guardConfirmedListing(guard, won);
  assert.deepEqual(drops, []);
  await settleConfirmedListing(guard, won);
  await settleConfirmedListing(guard, won);
  assert.deepEqual(drops, [
    {
      nodeId: NODE,
      modelId: MODEL,
      listed: { inputAtomicPerMtok: '100', outputAtomicPerMtok: '200' },
      live: { inputAtomicPerMtok: '80', outputAtomicPerMtok: '150' },
    },
  ]);
});

void test('accepting a lower price keeps the stored price and still reports the drop', async () => {
  const { guard, recorded, drops } = guardFor([confirmed('100', '200')], {
    pinned: NODE,
  });
  const won = winner('80', '150');
  await guardConfirmedListing(guard, won);
  await settleConfirmedListing(guard, won);
  assert.deepEqual(recorded, []);
  assert.equal(drops.length, 1);
});

void test('an accepted rise is stored once the paid question has been sent', async () => {
  const { guard, recorded } = guardFor([confirmed('100', '200')], {
    pinned: NODE,
  });
  const won = winner('150', '200');
  await guardConfirmedListing(guard, won);
  assert.deepEqual(recorded, []);
  await settleConfirmedListing(guard, won);
  assert.deepEqual(recorded, [confirmed('150', '200')]);
});

void test('an accepted rise whose question is never sent stores nothing, so the old price still refuses it', async () => {
  const initial = [confirmed('100', '200')];
  const accepting = guardFor(initial, { pinned: NODE });
  await guardConfirmedListing(accepting.guard, winner('150', '200'));
  assert.deepEqual(accepting.recorded, []);
  const later = guardFor(initial, { accept: false, pinned: NODE });
  await assert.rejects(
    guardConfirmedListing(later.guard, winner('150', '200')),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.PRICE_CHANGED,
  );
  assert.deepEqual(later.recorded, []);
});

void test('settling a paid question stores only the seller that answered it', async () => {
  const { guard, recorded } = guardFor([]);
  await guardConfirmedListing(guard, winner('100', '200', 'node-b'));
  const answered = winner('300', '400');
  await guardConfirmedListing(guard, answered);
  await settleConfirmedListing(guard, answered);
  assert.deepEqual(recorded, [confirmed('300', '400')]);
});

void test('a store that fails after a sent question does not change its answer', async () => {
  const { guard, recorded } = guardFor([confirmed('100', '200')], {
    pinned: NODE,
    failWrite: true,
  });
  const won = winner('150', '200');
  await guardConfirmedListing(guard, won);
  await settleConfirmedListing(guard, won);
  assert.deepEqual(recorded, []);
});

void test('a drop notice that throws after the send does not change the answer', async () => {
  const recorded: ConfirmedListing[] = [];
  const guard = listingGuardFor(
    {
      readListings: async () => [confirmed('100', '200')],
      recordListing: async (listing: ConfirmedListing) => {
        recorded.push(listing);
        return LISTING_RECORD.REPLACED;
      },
      acceptPriceChange: false,
      onPriceDrop: () => {
        throw new Error('stderr closed');
      },
    },
    NODE,
    '1000',
    undefined,
  );
  assert.ok(guard);
  const won = winner('80', '150');
  await guardConfirmedListing(guard, won);
  await assert.doesNotReject(settleConfirmedListing(guard, won));
  assert.deepEqual(recorded, []);
});
