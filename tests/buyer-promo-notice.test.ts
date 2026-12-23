import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
  settleConfirmedListing,
  type PriceDrop,
} from '@gyblos/buyer/confirmed-listing';
import type { PromoNotice } from '@gyblos/buyer/promo-notice';

const OWNER = 'owner-a';
const NODE = 'node-a';
const MODEL = 'model-a';
const LISTED = { inputAtomicPerMtok: '100', outputAtomicPerMtok: '200' };
const HALF = { inputAtomicPerMtok: '50', outputAtomicPerMtok: '100' };

function promoWinner(prices: typeof LISTED, promoAccepted?: boolean) {
  return {
    nodeId: NODE,
    listedPrices: LISTED,
    ...(promoAccepted === undefined ? {} : { promoAccepted }),
    quote: {
      offer: {
        owner: OWNER,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices,
      },
    },
  };
}

async function answered(
  won: ReturnType<typeof promoWinner>,
  onPromo?: (notice: PromoNotice) => void,
) {
  const promos: PromoNotice[] = [];
  const drops: PriceDrop[] = [];
  const guard = listingGuardFor(
    {
      readListings: async () => [
        { owner: OWNER, nodeId: NODE, modelId: MODEL, ...LISTED },
      ],
      recordListing: async () => undefined,
      onPriceDrop: (drop) => {
        drops.push(drop);
      },
      onPromo:
        onPromo ??
        ((notice) => {
          promos.push(notice);
        }),
    },
    NODE,
    '1000',
    undefined,
  );
  assert.ok(guard);
  await guardConfirmedListing(guard, won);
  assert.deepEqual([promos, drops], [[], []]);
  await settleConfirmedListing(guard, won);
  return { promos, drops };
}

void test('a price lowered by an accepted promo code is reported as the code, never as a price drop of the seller', async () => {
  assert.deepEqual(await answered(promoWinner(HALF, true)), {
    promos: [
      {
        accepted: true,
        nodeId: NODE,
        modelId: MODEL,
        listed: LISTED,
        live: HALF,
      },
    ],
    drops: [],
  });
});

void test('a promo code the seller refused is reported with the listed price that was paid', async () => {
  assert.deepEqual(await answered(promoWinner(LISTED, false)), {
    promos: [
      {
        accepted: false,
        nodeId: NODE,
        modelId: MODEL,
        listed: LISTED,
        live: LISTED,
      },
    ],
    drops: [],
  });
});

void test('nothing is said about a promo code when none was sent or the accepted code did not lower the price', async () => {
  const silent = { promos: [], drops: [] };
  assert.deepEqual(await answered(promoWinner(LISTED)), silent);
  assert.deepEqual(await answered(promoWinner(LISTED, true)), silent);
  const drop = await answered(promoWinner(HALF));
  assert.deepEqual([drop.promos.length, drop.drops.length], [0, 1]);
});

void test('a failing promo notice never fails the answer', async () => {
  await assert.doesNotReject(
    answered(promoWinner(HALF, true), () => {
      throw new Error('broken terminal');
    }),
  );
});
