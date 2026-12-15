import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import { recordConfirmedListing } from '@gyblos/buyer/listing-record';
import { initializeBuyer } from '@gyblos/node/buyer-init';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

const LISTING = {
  owner,
  nodeId: sellerNodeId,
  modelId: 'qwen3-0.6b',
  inputAtomicPerMtok: '500000',
  outputAtomicPerMtok: '1500000',
};

void test('a recording that expects no row is refused when the store already holds one, and the stored price stays', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  assert.equal(
    await recordConfirmedListing(fixture.environment, LISTING, null),
    'added',
  );
  const raised = { ...LISTING, inputAtomicPerMtok: '900000' };
  assert.equal(
    await recordConfirmedListing(fixture.environment, raised, null),
    'conflict',
  );
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    LISTING,
  ]);
});

void test('two recordings that both expect no row land as one listing and one refusal', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const statuses = await Promise.all([
    recordConfirmedListing(fixture.environment, LISTING, null),
    recordConfirmedListing(
      fixture.environment,
      { ...LISTING, inputAtomicPerMtok: '900000' },
      null,
    ),
  ]);
  assert.deepEqual(statuses, ['added', 'conflict']);
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    LISTING,
  ]);
});

void test('a replacement is written only when the stored prices are the ones it expects', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  await recordConfirmedListing(fixture.environment, LISTING, null);
  const raised = { ...LISTING, inputAtomicPerMtok: '900000' };
  assert.equal(
    await recordConfirmedListing(fixture.environment, raised, {
      ...LISTING,
      inputAtomicPerMtok: '1',
    }),
    'conflict',
  );
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    LISTING,
  ]);
  assert.equal(
    await recordConfirmedListing(fixture.environment, raised, LISTING),
    'replaced',
  );
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    raised,
  ]);
});
