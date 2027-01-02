import assert from 'node:assert/strict';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_DISCOVERY,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { createSharedListings } from '@gyblos/buyer/shared-listing';
import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import { discoveryResponse } from './support/buyer-discovery';
import { fixture, other } from './support/buyer-https-discovery';
import { refusal } from './support/renewal-rig';

async function queued(
  t: test.TestContext,
  { https = false, replay = false, unrelated = false } = {},
) {
  const {
    auto,
    open,
    entry,
    first,
    state,
    run,
    nodeId,
    known,
    confirmed,
    now,
  } = await fixture(t);
  const sequence = entry.presence.record.sequence + 1;
  const catalog = { ...run.known.catalog, sequence };
  const presence = {
    ...run.known.presence!,
    sequence: sequence + 1,
    catalogDigest: await catalogDigestV2(catalog),
  };
  const signed = {
    catalog: await signPublicV2(catalog, run.nodeSigner),
    presence: await signPublicV2(presence, run.nodeSigner),
  };
  const next = https
    ? {
        ...signed,
        httpsProof: await sellerHttpsProof(
          signed.presence,
          other,
          run.nodeSigner,
        ),
      }
    : signed;
  const initial = https ? first : entry;
  const listings = createSharedListings();
  const wait = busyWait(parseBuyerRoutingPolicy(), { pause: async () => {} });
  const renewal = listingRenewal(0, wait);
  const reads: string[] = [];
  const find = (signal = t.signal) =>
    discoverBuyerSellers(https ? open : auto, state, {
      ...confirmed,
      known,
      now,
      listings,
      signal,
      ...renewal.reading(),
      fetch: async (url) => {
        reads.push(new URL(String(url)).searchParams.get('limit')!);
        return discoveryResponse([
          reads.length === 1 || replay ? initial : next,
        ]);
      },
    });
  assert.equal((await find()).sellers[0]?.nodeId, nodeId);
  const watcher = wait.watching(undefined);
  watcher.onSellerFailure({
    nodeId: unrelated ? 'another-seller' : nodeId,
    phase: SELLER_FAILURE_PHASES.QUOTE,
    code: CONTROL_CODES.BUSY,
  });
  watcher.unserved(new Map(), new Map());
  const turn = () => renewal.turn(refusal, t.signal);
  assert.ok(await turn());
  assert.ok(await state.observe({ ...run.known, catalog, presence }));
  assert.deepEqual((await find()).sellers, []);
  assert.equal(reads.length, 1);
  assert.ok(await turn());
  return { find, nodeId, reads, turn };
}

const expectedReads = [
  String(BUYER_DISCOVERY.pageSize),
  String(BUYER_DISCOVERY.rereadPageSize),
];

for (const https of [false, true])
  void test(`a waiting buyer rechecks a superseded ${https ? 'HTTPS' : 'Iroh'} listing on the next poll`, async (t) => {
    const { find, nodeId, reads } = await queued(t, { https });
    const { sellers } = await find();
    assert.deepEqual(reads, expectedReads);
    assert.equal(sellers.length, 1);
    assert.equal(sellers[0]?.nodeId, nodeId);
    assert.equal(sellers[0]?.httpsOrigin, https ? other : undefined);
    assert.deepEqual((await find()).sellers, sellers);
    assert.deepEqual(reads, expectedReads);
  });

void test('a replayed route stays unusable and cannot restart the queue budget', async (t) => {
  const { find, reads, turn } = await queued(t, { https: true, replay: true });
  assert.deepEqual((await find()).sellers, []);
  assert.deepEqual(reads, expectedReads);
  for (let poll = 1; poll < BUYER_ROUTING_DEFAULTS.queueSilentPolls; poll++) {
    assert.ok(await turn());
    assert.deepEqual((await find()).sellers, []);
  }
  assert.equal(await turn(), false);
  assert.deepEqual(reads, expectedReads);
});

void test('a different busy seller does not force a route refresh', async (t) => {
  const { find, reads } = await queued(t, { unrelated: true });
  assert.deepEqual((await find()).sellers, []);
  assert.deepEqual(reads, [String(BUYER_DISCOVERY.pageSize)]);
});

void test('cancelling before the next poll prevents the listing refresh', async (t) => {
  const { find, reads } = await queued(t);
  const signal = AbortSignal.abort();
  await assert.rejects(find(signal), (error) => error === signal.reason);
  assert.deepEqual(reads, [String(BUYER_DISCOVERY.pageSize)]);
});
