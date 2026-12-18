import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  listingGuardFor,
  settleConfirmedListing,
  type IndexListing,
} from '@gyblos/buyer/confirmed-listing';
import { LISTING_RECORD } from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';

const OWNER = 'owner-a';
const NODE = 'node-a';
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

function quote(input: string, output: string, listed: IndexListing[]) {
  return {
    nodeId: NODE,
    listed,
    quote: {
      offer: {
        owner: OWNER,
        nodeId: NODE,
        selection: { modelId: MODEL, variant: 'base', quantization: 'q4' },
        model: { contextTokens: 8192 },
        prices: { inputAtomicPerMtok: input, outputAtomicPerMtok: output },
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
