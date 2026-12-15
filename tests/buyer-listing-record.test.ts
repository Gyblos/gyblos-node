import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import {
  recordChosenListing,
  recordConfirmedListing,
  withConfirmedListing,
} from '@gyblos/buyer/listing-record';
import {
  parseBuyerSelectionConfig,
  type ConfirmedListing,
} from '@gyblos/buyer/selection-config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

const LISTING = {
  owner,
  nodeId: sellerNodeId,
  modelId: 'qwen3-0.6b',
  inputAtomicPerMtok: '500000',
  outputAtomicPerMtok: '1500000',
};

function nodeIdOf(index: number): string {
  return index.toString(16).padStart(64, '0');
}

void test('a chosen listing is added to the config once and its prices are replaced in place', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  assert.equal(
    await recordConfirmedListing(fixture.environment, LISTING),
    'added',
  );
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    LISTING,
  ]);
  const before = await readFile(fixture.path, 'utf8');
  assert.equal(
    await recordConfirmedListing(fixture.environment, LISTING),
    'unchanged',
  );
  assert.equal(await readFile(fixture.path, 'utf8'), before);
  const repriced = { ...LISTING, inputAtomicPerMtok: '400000' };
  assert.equal(
    await recordConfirmedListing(fixture.environment, repriced),
    'replaced',
  );
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    repriced,
  ]);
});

void test('a zero price is recorded as a real price, not dropped', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const free = {
    ...LISTING,
    inputAtomicPerMtok: '0',
    outputAtomicPerMtok: '0',
  };
  assert.equal(
    await recordConfirmedListing(fixture.environment, free),
    'added',
  );
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    free,
  ]);
});

void test('a new listing is refused once the config holds the maximum, and a known one is still replaced', () => {
  const full = Array.from(
    { length: BUYER_SELECTION.maxConfirmedListings },
    (_, index) => ({
      ...LISTING,
      nodeId: nodeIdOf(index + 1),
    }),
  );
  const added = withConfirmedListing(buildBuyerInit(answers()), LISTING);
  assert.equal(added.status, 'added');
  assert.deepEqual(parseBuyerSelectionConfig(added.value).confirmedListings, [
    LISTING,
  ]);
  const base = { ...buildBuyerInit(answers()), confirmedListings: full };
  assert.equal(withConfirmedListing(base, LISTING).status, 'full');
  const first = full[0] ?? LISTING;
  const repriced = { ...first, inputAtomicPerMtok: '400000' };
  const replaced = withConfirmedListing(base, repriced);
  assert.equal(replaced.status, 'replaced');
  assert.equal(
    parseBuyerSelectionConfig(replaced.value).confirmedListings?.length,
    BUYER_SELECTION.maxConfirmedListings,
  );
  assert.equal(withConfirmedListing(base, first).status, 'unchanged');
});

void test('recording without an initialized buyer home reports missing and writes nothing', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  assert.equal(
    await recordConfirmedListing(fixture.environment, LISTING),
    'missing',
  );
});

void test('a chosen paid listing is handed to the recorder as its confirmed prices, and a failing recorder never rejects the chat', async () => {
  const choice = {
    owner,
    nodeId: sellerNodeId,
    modelId: 'qwen3-0.6b',
    variant: 'base',
    quantization: 'q8',
    contextTokens: 2048,
    inputAtomicPerMtok: '500000',
    outputAtomicPerMtok: '1500000',
    expiresAt: Date.now() + 60_000,
  } as unknown as BuyerSellerChoice;
  const seen: ConfirmedListing[] = [];
  recordChosenListing(async (listing) => {
    seen.push(listing);
  }, choice);
  recordChosenListing(async () => {
    throw new Error('disk full');
  }, choice);
  recordChosenListing(undefined, choice);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [LISTING]);
});
