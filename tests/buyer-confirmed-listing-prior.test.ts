import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
  recheckListing,
  settleConfirmedListing,
  type IndexListing,
} from '@gyblos/buyer/confirmed-listing';
import { LISTING_RECORD } from '@gyblos/buyer/listing-record';
import {
  parseBuyerSelectionConfig,
  type ConfirmedListing,
} from '@gyblos/buyer/selection-config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  answers,
  sellerNodeId as NODE,
  owner as OWNER,
} from './support/buyer-init';

const MODEL = 'model-a';

const row: IndexListing = {
  owner: OWNER,
  nodeId: NODE,
  modelId: MODEL,
  variant: 'base',
  quantization: 'q4',
  contextTokens: 8192,
  inputAtomicPerMtok: '100',
  outputAtomicPerMtok: '200',
};

function confirmed(input: string, output: string): ConfirmedListing {
  return {
    owner: OWNER,
    nodeId: NODE,
    modelId: MODEL,
    inputAtomicPerMtok: input,
    outputAtomicPerMtok: output,
  };
}

function quote(
  input: string,
  output: string,
  listed: IndexListing[],
  cachedInputAtomicPerMtok?: string,
) {
  return {
    nodeId: NODE,
    listed,
    quote: {
      offer: {
        owner: OWNER,
        nodeId: NODE,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices: {
          inputAtomicPerMtok: input,
          outputAtomicPerMtok: output,
          ...(cachedInputAtomicPerMtok !== undefined && {
            cachedInputAtomicPerMtok,
          }),
        },
      },
    },
  };
}

void test('a recorded listing names the row the guard decided against: none for a first question, the stored row for an accepted rise', async () => {
  const calls: unknown[][] = [];
  const recordListing = async (listing: ConfirmedListing, prior?: unknown) => {
    calls.push([listing, prior]);
    return LISTING_RECORD.ADDED;
  };
  const first = listingGuardFor(
    { readListings: async () => [], recordListing },
    undefined,
    '1000000000',
    undefined,
  );
  assert.ok(first);
  await guardConfirmedListing(first, quote('100', '200', [row]));
  const accepting = listingGuardFor(
    {
      readListings: async () => [confirmed('100', '200')],
      recordListing,
      acceptPriceChange: true,
    },
    undefined,
    '1000000000',
    undefined,
  );
  assert.ok(accepting);
  const rise = quote('150', '200', []);
  await guardConfirmedListing(accepting, rise);
  await settleConfirmedListing(accepting, rise);
  assert.deepEqual(calls, [
    [confirmed('100', '200'), null],
    [confirmed('150', '200'), confirmed('100', '200')],
  ]);
});

for (const indexed of [true, false]) {
  void test(`a new ${indexed ? 'indexed' : 'direct'} seller with a cache discount passes the pre-send listing recheck after a TOML round trip`, async () => {
    const saved: ConfirmedListing[] = [];
    const guard = listingGuardFor(
      {
        readListings: async () => {
          const document = serializeBuyerConfigDocument({
            ...buildBuyerInit(answers()),
            confirmedListings: saved,
          });
          return (
            parseBuyerSelectionConfig(parseBuyerConfigToml(document))
              .confirmedListings ?? []
          );
        },
        recordListing: async (listing) => {
          saved.push(listing);
          return LISTING_RECORD.ADDED;
        },
      },
      undefined,
      '1000000000',
      undefined,
    );
    assert.ok(guard);
    const won = quote('100', '200', indexed ? [row] : [], '20');
    await guardConfirmedListing(guard, won);
    await recheckListing(guard, won);
    assert.deepEqual(saved, [confirmed('100', '200')]);
    assert.equal(won.quote.offer.prices.cachedInputAtomicPerMtok, '20');
    saved[0] = confirmed('101', '200');
    await assert.rejects(recheckListing(guard, won), {
      code: SESSION_CODES.PRICE_CHANGED,
    });
  });
}

void test('accepting a cache discount records only public rates', async () => {
  const saved: ConfirmedListing[] = [];
  const guard = listingGuardFor(
    {
      acceptPriceChange: true,
      readListings: async () => saved,
      recordListing: async (listing) => {
        saved.push(listing);
        return LISTING_RECORD.ADDED;
      },
    },
    undefined,
    '1000000000',
    undefined,
  );
  assert.ok(guard);
  const won = quote('100', '200', [row], '20');
  await guardConfirmedListing(guard, won);
  await recheckListing(guard, won);
  await settleConfirmedListing(guard, won);
  assert.deepEqual(saved, [confirmed('100', '200')]);
});

void test('a cache discount alone does not announce a drop in unchanged listing prices', async () => {
  const drops: unknown[] = [];
  const guard = listingGuardFor(
    {
      acceptPriceChange: true,
      readListings: async () => [confirmed('100', '200')],
      onPriceDrop: (drop) => drops.push(drop),
    },
    undefined,
    '1000000000',
    undefined,
  );
  assert.ok(guard);
  const won = quote('100', '200', [row], '20');
  await guardConfirmedListing(guard, won);
  await settleConfirmedListing(guard, won);
  assert.deepEqual(drops, []);
});
