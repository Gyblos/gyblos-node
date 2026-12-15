import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  guardedSelect,
  listingGuardFor,
  settleConfirmedListing,
  type IndexListing,
  type PriceDrop,
} from '@gyblos/buyer/confirmed-listing';
import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { LISTING_RECORD } from '@gyblos/buyer/listing-record';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const OWNER = 'owner-a';
const NODE = 'node-a';
const MODEL = 'model-a';

function listed(
  input: string,
  output: string,
  overrides: Partial<IndexListing> = {},
): IndexListing {
  return {
    owner: OWNER,
    nodeId: NODE,
    modelId: MODEL,
    variant: 'base',
    quantization: 'q4',
    contextTokens: 8192,
    inputAtomicPerMtok: input,
    outputAtomicPerMtok: output,
    ...overrides,
  };
}

function winner(input: string, output: string, rows: IndexListing[]) {
  return {
    nodeId: NODE,
    listed: rows,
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

function confirmed(input: string, output: string): ConfirmedListing {
  return {
    owner: OWNER,
    nodeId: NODE,
    modelId: MODEL,
    inputAtomicPerMtok: input,
    outputAtomicPerMtok: output,
  };
}

function store(initial: ConfirmedListing[], accept = false, pinned = true) {
  const recorded: ConfirmedListing[] = [];
  const drops: PriceDrop[] = [];
  return {
    recorded,
    drops,
    guard: {
      accept,
      pinned,
      read: async () => initial,
      record: async (listing: ConfirmedListing) => {
        recorded.push(listing);
      },
      onDrop: (drop: PriceDrop) => {
        drops.push(drop);
      },
      held: new Map(),
    },
  };
}

function refusedWith(code: string) {
  return (error: unknown) =>
    error instanceof UnsentSellerChoiceError && error.code === code;
}

void test('a first paid question records the index price as the confirmed listing when the live quote matches it', async () => {
  const { guard, recorded } = store([]);
  await guardConfirmedListing(
    guard,
    winner('100', '200', [listed('100', '200')]),
  );
  assert.deepEqual(recorded, [confirmed('100', '200')]);
});

void test('a first paid question whose live price is above the index price is refused as a price change and records nothing', async () => {
  const { guard, recorded } = store([]);
  await assert.rejects(
    guardConfirmedListing(guard, winner('150', '200', [listed('100', '200')])),
    refusedWith(SESSION_CODES.PRICE_CHANGED),
  );
  assert.deepEqual(recorded, []);
});

void test('the confirmed price is the reference, so an index that rose does not raise the limit', async () => {
  const { guard, recorded } = store([confirmed('100', '200')]);
  await assert.rejects(
    guardConfirmedListing(guard, winner('150', '300', [listed('150', '300')])),
    refusedWith(SESSION_CODES.PRICE_CHANGED),
  );
  assert.deepEqual(recorded, []);
});

void test('a live price equal to the confirmed price passes without a write, even when the index rose', async () => {
  const { guard, recorded } = store([confirmed('100', '200')]);
  await guardConfirmedListing(
    guard,
    winner('100', '200', [listed('150', '300')]),
  );
  assert.deepEqual(recorded, []);
});

void test('accepting a rise stores nothing before the paid question is sent', async () => {
  const { guard, recorded } = store([confirmed('100', '200')], true);
  await guardConfirmedListing(
    guard,
    winner('150', '200', [listed('150', '200')]),
  );
  assert.deepEqual(recorded, []);
});

void test('two listings for the same seller and model fail closed as unverified and record nothing', async () => {
  const { guard, recorded } = store([]);
  await assert.rejects(
    guardConfirmedListing(
      guard,
      winner('100', '200', [
        listed('100', '200', { quantization: 'q4' }),
        listed('300', '400', { quantization: 'fp16' }),
      ]),
    ),
    refusedWith(SESSION_CODES.UNVERIFIED),
  );
  assert.deepEqual(recorded, []);
});

void test('a stored listing is the reference when the index no longer lists the seller, so a rise is still refused', async () => {
  const { guard, recorded } = store([confirmed('100', '200')]);
  await assert.rejects(
    guardConfirmedListing(guard, winner('150', '200', [])),
    refusedWith(SESSION_CODES.PRICE_CHANGED),
  );
  await guardConfirmedListing(guard, winner('100', '200', []));
  assert.deepEqual(recorded, []);
});

void test('a pinned first paid question whose seller the index does not list fails closed as unverified', async () => {
  const { guard, recorded } = store([]);
  await assert.rejects(
    guardConfirmedListing(guard, winner('100', '200', [])),
    refusedWith(SESSION_CODES.UNVERIFIED),
  );
  assert.deepEqual(recorded, []);
});

void test('a pinned first paid question the index does not list pays once --accept-price-change is set', async () => {
  const { guard, recorded } = store([], true);
  await guardConfirmedListing(guard, winner('100', '200', []));
  assert.deepEqual(recorded, []);
});

void test('a pinned first paid question the index does not list is refused with what to do next', async () => {
  const { guard } = store([]);
  await assert.rejects(
    guardConfirmedListing(guard, winner('100', '200', [])),
    (error: unknown) => {
      const detail = classifyPaidError(error)?.detail ?? '';
      assert.match(detail, /--accept-price-change/);
      assert.match(detail, /gyblos buyer sellers/);
      return true;
    },
  );
});

void test('an index listing whose quantization differs from the signed quote fails closed as unverified', async () => {
  const { guard, recorded } = store([]);
  await assert.rejects(
    guardConfirmedListing(
      guard,
      winner('100', '200', [listed('100', '200', { quantization: 'fp16' })]),
    ),
    refusedWith(SESSION_CODES.UNVERIFIED),
  );
  assert.deepEqual(recorded, []);
});

void test('a selection without a listing guard returns the winner unchanged, even above the index price', async () => {
  const picked = winner('150', '200', [listed('100', '200')]);
  const select = async () => picked;
  const result = await guardedSelect(select, undefined)();
  assert.equal(result, picked);
});

void test('a guarded selection refuses a rise before the caller receives the winner', async () => {
  const { guard, recorded } = store([confirmed('100', '200')]);
  const select = async () => winner('150', '200', [listed('150', '200')]);
  await assert.rejects(
    guardedSelect(select, guard)(),
    refusedWith(SESSION_CODES.PRICE_CHANGED),
  );
  assert.deepEqual(recorded, []);
});

void test('a listing guard covers every paid question with readable listings, and only a pinned one requires the index', () => {
  const readable = { readListings: async () => [] };
  assert.equal(listingGuardFor({}, NODE, '1000', undefined), undefined);
  assert.equal(
    listingGuardFor(readable, undefined, '1000', undefined)?.pinned,
    false,
  );
  assert.equal(
    listingGuardFor(readable, NODE, '1000', undefined)?.pinned,
    true,
  );
  assert.equal(listingGuardFor(readable, NODE, '0', undefined), undefined);
  assert.equal(
    listingGuardFor(readable, NODE, '1000', undefined)?.accept,
    false,
  );
  assert.equal(
    listingGuardFor(
      { ...readable, acceptPriceChange: true },
      NODE,
      '1000',
      undefined,
    )?.accept,
    true,
  );
});

void test('a listing guard without a recorder fails closed instead of paying without a record', async () => {
  const guard = listingGuardFor(
    { readListings: async () => [] },
    NODE,
    '1000',
    undefined,
  );
  assert.ok(guard);
  await assert.rejects(
    guard.record(confirmed('100', '200'), null),
    refusedWith(SESSION_CODES.UNVERIFIED),
  );
});

void test('a store with no room for another seller refuses the paid question before it is sent, with or without the acceptance', async () => {
  const full = Array.from(
    { length: BUYER_SELECTION.maxConfirmedListings },
    (_, index) => ({
      ...confirmed('1', '1'),
      nodeId: `other-${index}`,
    }),
  );
  for (const acceptPriceChange of [false, true]) {
    const guard = listingGuardFor(
      {
        readListings: async () => full,
        recordListing: async () => LISTING_RECORD.ADDED,
        acceptPriceChange,
      },
      NODE,
      '1000',
      undefined,
    );
    assert.ok(guard);
    const select = guardedSelect(
      async () => winner('100', '200', [listed('100', '200')]),
      guard,
    );
    await assert.rejects(select(), refusedWith(SESSION_CODES.UNVERIFIED));
  }
});

void test('an automatic first paid question with no index row records the live price it is opened at', async () => {
  const { guard, recorded } = store([], false, false);
  await guardConfirmedListing(guard, winner('100', '200', []));
  assert.deepEqual(recorded, [confirmed('100', '200')]);
});

void test('an automatic first paid question still refuses a live rise above the index price', async () => {
  const { guard, recorded } = store([], false, false);
  await assert.rejects(
    guardConfirmedListing(guard, winner('150', '200', [listed('100', '200')])),
    refusedWith(SESSION_CODES.PRICE_CHANGED),
  );
  assert.deepEqual(recorded, []);
});

void test('a stored listing stays the reference when the index now lists two rows for the model', async () => {
  const { guard, recorded } = store([confirmed('100', '200')]);
  await guardConfirmedListing(
    guard,
    winner('100', '200', [
      listed('100', '200', { quantization: 'q4' }),
      listed('300', '400', { quantization: 'fp16' }),
    ]),
  );
  assert.deepEqual(recorded, []);
});

void test('a price drop is paid at the live price and records nothing, its notice waits for the paid question', async () => {
  const { guard, recorded, drops } = store([confirmed('100', '200')]);
  await guardConfirmedListing(
    guard,
    winner('80', '150', [listed('80', '150')]),
  );
  assert.deepEqual(recorded, []);
  assert.deepEqual(drops, []);
});

void test('a free quote is not checked against the confirmed price', async () => {
  const { guard, recorded, drops } = store([confirmed('100', '200')]);
  const free = winner('0', '0', [listed('0', '0')]);
  await guardConfirmedListing(guard, free);
  await settleConfirmedListing(guard, free);
  assert.deepEqual(recorded, []);
  assert.deepEqual(drops, []);
});

void test('a pinned free quote the index does not list is not refused', async () => {
  const { guard, recorded } = store([]);
  await guardConfirmedListing(guard, winner('0', '0', []));
  assert.deepEqual(recorded, []);
});

void test('a price that does not move reports no drop', async () => {
  const { guard, drops } = store([confirmed('100', '200')]);
  await guardConfirmedListing(guard, winner('100', '200', []));
  assert.deepEqual(drops, []);
});

void test('a store that cannot be read or written refuses the paid question as unsent', async () => {
  const failing = new Error('store unavailable');
  const unreadable = listingGuardFor(
    {
      readListings: async () => {
        throw failing;
      },
    },
    NODE,
    '1000',
    undefined,
  );
  assert.ok(unreadable);
  await assert.rejects(
    guardedSelect(
      async () => winner('100', '200', [listed('100', '200')]),
      unreadable,
    )(),
    refusedWith(SESSION_CODES.UNVERIFIED),
  );
  const unwritable = listingGuardFor(
    {
      readListings: async () => [],
      recordListing: async () => {
        throw failing;
      },
    },
    NODE,
    '1000',
    undefined,
  );
  assert.ok(unwritable);
  await assert.rejects(
    guardedSelect(
      async () => winner('100', '200', [listed('100', '200')]),
      unwritable,
    )(),
    refusedWith(SESSION_CODES.UNVERIFIED),
  );
});

void test('two identical index rows for the seller and model are one listing, not an ambiguity', async () => {
  const { guard, recorded } = store([]);
  await guardConfirmedListing(
    guard,
    winner('100', '200', [listed('100', '200'), listed('100', '200')]),
  );
  assert.deepEqual(recorded, [confirmed('100', '200')]);
});
