import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { CATALOG_STATE, NETWORK_CATALOG } from '@gyblos/node/catalog-model';
import { EXECUTION_PROFILES } from '@gyblos/protocol/constants';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { batchDeferred } from './support/batch-deferred';
import {
  devnetAnnouncements,
  devnetCatalogSession,
} from './support/desktop-network';
import {
  DISCOVERY_NOW,
  discoverySeller,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';

const MODEL = 'synthetic-model';
const future = ['future-v2'];

async function seller() {
  const source = await discoverySeller({ modelId: MODEL });
  const model = source.catalog.models[0]!;
  return async (
    listings: { variant: string; profiles?: string[]; free?: boolean }[],
    sequence = 1,
  ) => {
    const catalog = {
      ...source.catalog,
      sequence,
      models: listings.map(({ free, ...listing }) => ({
        ...model,
        ...listing,
        pricing: {
          ...model.pricing,
          network: DEVNET,
          asset: DEVNET_USDC,
          inputAtomicPerMtok: '0',
          outputAtomicPerMtok: free ? '0' : '10',
        },
      })),
    };
    return {
      catalog: await signPublicV2(catalog, source.signer),
      presence: await source.presenceFor(catalog, sequence + 1),
    };
  };
}

void test('the catalog counts only compatible sellers and keeps compatible variants of the same model', async () => {
  const first = await seller();
  const second = await seller();
  const listings = [
    await first([
      { variant: 'paid', profiles: future },
      { variant: 'shared', profiles: future, free: true },
      { variant: 'mixed', profiles: ['future-v2', EXECUTION_PROFILES.BASE] },
    ]),
    await second([{ variant: 'shared', free: true }]),
  ];
  const result = await devnetAnnouncements(
    async () => jsonResponse(200, sellersBody(listings)),
    MODEL,
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
  assert.deepEqual(
    result.models.map(({ variant, announcements }) => [variant, announcements]),
    [
      ['mixed', 1],
      ['shared', 1],
    ],
  );
});

for (const { when, anotherSeller, suspended } of [
  { when: 'alongside a compatible seller', anotherSeller: true },
  { when: 'even when the browse result becomes empty' },
  { when: 'while a renewal is pending', suspended: true },
]) {
  const name = `a signed profile change invalidates a paid offer ${when}`;
  void test(name, async (context) => {
    const stop = new AbortController();
    context.after(() => stop.abort());
    const started = batchDeferred<void>();
    const pending = batchDeferred<void>();
    context.after(() => pending.resolve());
    const chosen = await seller();
    const other = await seller();
    const siblings = anotherSeller ? [await other([{ variant: 'paid' }])] : [];
    let listings = [await chosen([{ variant: 'paid' }]), ...siblings];
    let now = DISCOVERY_NOW;
    let pause = false;
    const session = devnetCatalogSession(
      async (url) => {
        if (new URL(url).pathname.endsWith('/models'))
          return jsonResponse(200, {
            models: [{ id: MODEL, sellers: listings.length }],
            generatedAt: now,
          });
        const response = jsonResponse(200, sellersBody(listings));
        if (pause) {
          started.resolve();
          await pending.promise;
        }
        return response;
      },
      () => now,
      stop.signal,
    );
    const [initial, sibling] = (await session.browse()).models;
    assert.ok(initial?.offerId && session.resolve(initial.offerId));
    pause = suspended === true;
    const renewal = session.refresh(initial.offerId);
    if (suspended) await started.promise;
    else assert.ok(await renewal);
    pause = false;
    now = DISCOVERY_NOW + NETWORK_CATALOG.OPENING_READ_MS;
    assert.ok(now < initial.expiresAt);
    listings = [
      await chosen([{ variant: 'paid', profiles: future }], 3),
      ...siblings,
    ];
    const refreshed = await session.browse();
    assert.equal(
      refreshed.state,
      sibling ? CATALOG_STATE.READY : CATALOG_STATE.EMPTY,
    );
    assert.deepEqual(refreshed.models, sibling ? [sibling] : []);
    assert.equal(session.resolve(initial.offerId), undefined);
    pending.resolve();
    if (suspended) assert.equal(await renewal, undefined);
    assert.equal(await session.refresh(initial.offerId), undefined);
    if (sibling?.offerId) assert.ok(session.resolve(sibling.offerId));
  });
}
