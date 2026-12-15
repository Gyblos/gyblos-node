import assert from 'node:assert/strict';
import { existsSync, unlinkSync } from 'node:fs';
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import {
  readConfirmedListings,
  recordChosenListing,
  recordConfirmedListing,
  settleListingLock,
  withConfirmedListing,
} from '@gyblos/buyer/listing-record';
import {
  parseBuyerSelectionConfig,
  type ConfirmedListing,
} from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

const LISTING = {
  owner,
  nodeId: sellerNodeId,
  modelId: 'qwen3-0.6b',
  inputAtomicPerMtok: '500000',
  outputAtomicPerMtok: '1500000',
};

async function readDiagnosticsText(directory: string): Promise<string> {
  const names = await readdir(directory, { recursive: true }).catch(() => []);
  const texts = await Promise.all(
    names.map((name) =>
      readFile(join(directory, name), 'utf8').catch(() => ''),
    ),
  );
  return texts.join('\n');
}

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

void test('recordings started together both land, one after the other', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const other = { ...LISTING, nodeId: nodeIdOf(7) };
  const statuses = await Promise.all([
    recordConfirmedListing(fixture.environment, LISTING),
    recordConfirmedListing(fixture.environment, other),
  ]);
  assert.deepEqual(statuses, ['added', 'added']);
  assert.deepEqual((await readBuyerConfig(fixture.path)).confirmedListings, [
    LISTING,
    other,
  ]);
});

void test('a synchronous recorder failure never throws to the chat', () => {
  assert.doesNotThrow(() =>
    recordChosenListing(
      () => {
        throw new Error('disk full');
      },
      {
        ...LISTING,
        expiresAt: Date.now() + 60_000,
      } as unknown as BuyerSellerChoice,
    ),
  );
});

void test('a failed write reports its static code to the local diagnostics log and no content', async (t) => {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'buyer-listing-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = {
    environment: { GYBLOS_HOME: join(directory, 'home') },
  };
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const held = await acquireProcessLock(
    rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    await assert.rejects(recordConfirmedListing(fixture.environment, LISTING));
    const logged = await readDiagnosticsText(
      rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.diagnostics),
    );
    assert.match(logged, /BUYER_LISTING_RECORD_FAILED/);
    assert.doesNotMatch(logged, new RegExp(LISTING.owner));
    assert.doesNotMatch(logged, new RegExp(LISTING.nodeId));
  } finally {
    await held.release();
  }
});

void test('an unreadable confirmed-listing store reports a static read code and no content', async (t) => {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'buyer-listing-read-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'home') };
  await initializeBuyer(answers(), {
    environment,
    prepareRole: async () => role(),
  });
  await writeFile(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig),
    'confirmed_listings = [ not-a-value',
  );
  await assert.rejects(readConfirmedListings(environment));
  const logged = await readDiagnosticsText(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.diagnostics),
  );
  assert.match(logged, /BUYER_LISTING_READ_FAILED/);
  assert.doesNotMatch(logged, /not-a-value/);
});

void test('a failed lock release never replaces the primary write failure, and is reported as cleanup', async () => {
  const primary = new Error('write failed');
  const reported: string[] = [];
  await assert.rejects(
    settleListingLock(
      {
        release: async () => {
          throw new Error('release failed');
        },
      },
      async () => {
        throw primary;
      },
      async () => {
        reported.push('cleanup');
      },
    ),
    (error: unknown) => error === primary,
  );
  assert.deepEqual(reported, ['cleanup']);
});

void test('a failed lock release after a written listing keeps the recorded result, and reports the cleanup', async () => {
  const reported: string[] = [];
  const result = await settleListingLock(
    {
      release: async () => {
        throw new Error('release failed');
      },
    },
    async () => 'added',
    async () => {
      reported.push('cleanup');
    },
  );
  assert.equal(result, 'added');
  assert.deepEqual(reported, ['cleanup']);
});

void test('a cleanup report that itself fails never replaces the primary write failure', async () => {
  const primary = new Error('write failed');
  await assert.rejects(
    settleListingLock(
      {
        release: async () => {
          throw new Error('release failed');
        },
      },
      async () => {
        throw primary;
      },
      async () => {
        throw new Error('log full');
      },
    ),
    (error: unknown) => error === primary,
  );
});

void test('a lock lost during the write rejects with the lock error, and records both the write and the release codes', async (t) => {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'buyer-listing-lost-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'home') };
  await initializeBuyer(answers(), {
    environment,
    prepareRole: async () => role(),
  });
  const lockPath = rolePathIn(
    environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.buyerInitLock,
  );
  let lost = false;
  const losing = new Proxy(environment, {
    get(target, key, receiver) {
      if (!lost && existsSync(lockPath)) {
        lost = true;
        unlinkSync(lockPath);
      }
      return Reflect.get(target, key, receiver);
    },
  });
  await assert.rejects(
    recordConfirmedListing(losing, LISTING),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      error.code === PRIVATE_FILE_CODES.UNAVAILABLE,
  );
  assert.equal(lost, true);
  const logged = await readDiagnosticsText(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.diagnostics),
  );
  assert.match(logged, /BUYER_LISTING_RECORD_FAILED/);
  assert.match(logged, /BUYER_LISTING_LOCK_RELEASE_FAILED/);
  assert.doesNotMatch(logged, new RegExp(LISTING.owner));
  assert.doesNotMatch(logged, new RegExp(LISTING.nodeId));
});
