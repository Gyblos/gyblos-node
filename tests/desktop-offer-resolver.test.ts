import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { CATALOG_STATE, NETWORK_CATALOG } from '@gyblos/node/catalog-model';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { devnetCatalogSession } from './support/desktop-network';
import {
  DISCOVERY_NOW,
  discoverySeller,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';
import { PUBLIC_TEST_NOW } from './support/public-records';

const MODEL = 'synthetic-paged-model';
const OTHER = 'synthetic-other-model';
const payer = '11111111111111111111111111111111';

async function seller(lifetimeMs: number, modelId = MODEL) {
  const source = await discoverySeller({
    modelId,
    presenceLifetimeMs: lifetimeMs,
  });
  return async (input: string, sequence: number, renewedUntil?: number) => {
    const catalog = {
      ...source.catalog,
      sequence,
      models: source.catalog.models.map((model) => ({
        ...model,
        pricing: {
          ...model.pricing,
          network: DEVNET,
          asset: DEVNET_USDC,
          inputAtomicPerMtok: input,
          outputAtomicPerMtok: '104000',
        },
      })),
    };
    const signed = await signPublicV2(catalog, source.signer);
    const presence = await source.presenceFor(catalog, sequence + 1);
    if (renewedUntil === undefined) return { catalog: signed, presence };
    const record = presence.record;
    if (record.kind !== PUBLIC_RECORD_KINDS.PRESENCE)
      throw new Error('Expected a presence record.');
    return {
      catalog: signed,
      presence: await signPublicV2(
        {
          ...record,
          issuedAt: PUBLIC_TEST_NOW + 2_000,
          expiresAt: renewedUntil,
        },
        source.signer,
      ),
    };
  };
}

async function pagedOffer() {
  const { createOfferResolver } = await import('@gyblos/node/catalog-session');
  const expiring = await seller(1_000);
  let later = [await expiring('26000', 1)];
  const elsewhere = await seller(1_000, OTHER);
  let others = [await elsewhere('26000', 1)];
  const sibling = await (await seller(60_000))('27000', 1);
  const first = await (await seller(60_000))('1', 1);
  let clock = DISCOVERY_NOW;
  let failing = false;
  const searches: string[] = [];
  const held = new Map<string, Promise<void>>();
  const respond = async (url: string) => {
    const target = new URL(url);
    if (target.pathname.endsWith('/models'))
      return jsonResponse(200, {
        models: [{ id: MODEL, sellers: 3 }],
        generatedAt: clock,
      });
    const model = target.searchParams.get('model') ?? '';
    await held.get(model);
    if (failing) return jsonResponse(503, { error: 'unavailable' });
    if (model === OTHER) return jsonResponse(200, sellersBody(others));
    if (model !== MODEL) return jsonResponse(200, sellersBody([]));
    return jsonResponse(
      200,
      target.searchParams.get('cursor') === null
        ? sellersBody([first], 'next-page')
        : sellersBody([...later, sibling]),
    );
  };
  const stop = new AbortController();
  const browse = devnetCatalogSession(respond, () => clock, stop.signal);
  const search = devnetCatalogSession(
    async (url) => {
      searches.push(new URL(url).searchParams.get('model') ?? '');
      return respond(url);
    },
    () => clock,
    stop.signal,
  );
  const listing = await search.lookup(MODEL);
  const offerAt = (input: string) => {
    const id = listing.models.find(
      (item) => item.inputAtomicPerMtok === input,
    )?.offerId;
    assert.ok(id);
    return id;
  };
  return {
    offerId: offerAt('26000'),
    siblingId: offerAt('27000'),
    nodeId: later[0]!.catalog.record.nodeId,
    siblingNodeId: sibling.catalog.record.nodeId,
    search,
    searches,
    held,
    current: createOfferResolver(browse, search),
    stop,
    async expire(renewAt?: string, until = PUBLIC_TEST_NOW + 62_000) {
      clock = PUBLIC_TEST_NOW + 5_000;
      if (renewAt === undefined) failing = true;
      else {
        later = [await expiring(renewAt, 3, until)];
        others = [await elsewhere(renewAt, 3, until)];
      }
    },
    async republish(at: number) {
      clock = at;
      later = [await expiring('26000', 5, PUBLIC_TEST_NOW + 62_000)];
    },
  };
}

void test('a selected later-page offer whose listing expired is found again when its seller renews it', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expire('26000');
    assert.equal(paged.search.resolve(paged.offerId), undefined);
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
  } finally {
    paged.stop.abort();
  }
});

void test('an offer id the search never listed starts no search request', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expire('26000');
    const before = paged.searches.length;
    assert.equal(await paged.current('ab'.repeat(32)), undefined);
    assert.equal(paged.searches.length, before);
  } finally {
    paged.stop.abort();
  }
});

void test('an expired offer whose seller re-announced another price is not found again', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expire('30000');
    assert.equal(await paged.current(paged.offerId), undefined);
    const listed = await paged.search.lookup(MODEL);
    assert.ok(
      listed.models.some((model) => model.inputAtomicPerMtok === '30000'),
    );
  } finally {
    paged.stop.abort();
  }
});

void test('refreshing an expired offer leaves a search for another model in flight untouched', async () => {
  const paged = await pagedOffer();
  let release = () => {};
  paged.held.set(
    OTHER,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await paged.expire('26000');
    const pending = paged.search.lookup(OTHER);
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
    release();
    const result = await pending;
    assert.equal(result.query, OTHER);
    assert.equal(result.state, CATALOG_STATE.READY);
  } finally {
    release();
    paged.stop.abort();
  }
});

void test('a failed refresh keeps the other listed offers and is not repeated at once', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expire();
    const before = paged.searches.length;
    assert.equal(await paged.current(paged.offerId), undefined);
    const after = paged.searches.length;
    assert.ok(after > before);
    assert.equal(await paged.current(paged.offerId), undefined);
    assert.equal(paged.searches.length, after);
    assert.equal(
      paged.search.resolve(paged.siblingId)?.nodeId,
      paged.siblingNodeId,
    );
  } finally {
    paged.stop.abort();
  }
});

void test('two reads of the same expired offer at once both find it again', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expire('26000');
    const [one, two] = await Promise.all([
      paged.current(paged.offerId),
      paged.current(paged.offerId),
    ]);
    assert.equal(one?.nodeId, paged.nodeId);
    assert.equal(two?.nodeId, paged.nodeId);
  } finally {
    paged.stop.abort();
  }
});

void test('refreshing an offer from another query does not hide the first one again', async () => {
  const paged = await pagedOffer();
  try {
    const otherId = (await paged.search.lookup(OTHER, true)).models[0]?.offerId;
    assert.ok(otherId);
    await paged.expire('26000');
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
    assert.ok(await paged.current(otherId));
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
  } finally {
    paged.stop.abort();
  }
});

void test('a renewed offer that expires again inside the refresh window is read again', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expire('26000', PUBLIC_TEST_NOW + 15_000);
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
    await paged.republish(PUBLIC_TEST_NOW + 20_000);
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
  } finally {
    paged.stop.abort();
  }
});

async function browsedOffer() {
  const { createOfferResolver } = await import('@gyblos/node/catalog-session');
  const chosen = await seller(90_000);
  const first = await chosen('26000', 1);
  const other = await (await seller(90_000))('27000', 1);
  let listed = [first, other];
  let clock = DISCOVERY_NOW;
  const stop = new AbortController();
  const session = () =>
    devnetCatalogSession(
      async (url) =>
        new URL(url).pathname.endsWith('/models')
          ? jsonResponse(200, {
              models: [{ id: MODEL, sellers: listed.length }],
              generatedAt: clock,
            })
          : jsonResponse(200, sellersBody(listed)),
      () => clock,
      stop.signal,
    );
  const browse = session();
  const models = (await browse.browse()).models;
  const offer = models.find((model) => model.inputAtomicPerMtok === '26000');
  assert.ok(offer?.offerId);
  return {
    browse,
    offerId: offer.offerId,
    expiresAt: offer.expiresAt,
    nodeId: first.catalog.record.nodeId,
    resolve: createOfferResolver(browse, session()),
    stop,
    async refresh(price?: string) {
      clock += NETWORK_CATALOG.REFRESH_MS;
      listed = price === undefined ? [other] : [await chosen(price, 3), other];
      return browse.browse();
    },
    at: (value: number) => {
      clock = value;
    },
  };
}

void test('a chosen seller missing from one list read stays chosen and listed for recovery until its signed expiry', async () => {
  const browsed = await browsedOffer();
  try {
    const shown = await browsed.refresh();
    assert.equal(shown.models.length, 1);
    assert.equal(
      (await browsed.resolve(browsed.offerId))?.nodeId,
      browsed.nodeId,
    );
    assert.ok((await browsed.browse.sellers())?.has(browsed.nodeId));
    await browsed.refresh();
    assert.ok(await browsed.resolve(browsed.offerId));
    browsed.at(browsed.expiresAt);
    assert.equal(await browsed.resolve(browsed.offerId), undefined);
    assert.notEqual(
      (await browsed.browse.sellers())?.has(browsed.nodeId),
      true,
    );
  } finally {
    browsed.stop.abort();
  }
});

void test('a chosen seller listed again at another price is not kept at the old one', async () => {
  const browsed = await browsedOffer();
  try {
    await browsed.refresh();
    await browsed.refresh('30000');
    assert.equal(await browsed.resolve(browsed.offerId), undefined);
    assert.ok((await browsed.browse.sellers())?.has(browsed.nodeId));
  } finally {
    browsed.stop.abort();
  }
});

void test('funding waits for the offer resolver before reading the channel', async () => {
  const seller = {
    owner: payer,
    nodeId: '78'.repeat(32),
    modelId: 'qwen',
    variant: null,
    quantization: null,
    expiresAt: Date.now() + 60_000,
    contextTokens: 1024,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '2',
  };
  const service = fundingHandlers({
    accepts: () => true,
    fundable: async () => true,
    policy: () => ({
      version: BUYER_API.VERSION,
      policyId: 'a',
      network: DEVNET,
      payer,
      mint: DEVNET_USDC,
      model: 'qwen',
      maxTokens: 256,
      maxAtomic: '100',
    }),
    rpcUrl: async () => 'https://example.invalid',
    balance: async () => '20000',
    resolveOffer: async () => seller,
    remaining: async (_policy, chosen) => {
      assert.equal(chosen.nodeId, seller.nodeId);
      return { blocker: null, channelRemainingAtomic: null };
    },
    copy: () => {},
    open: async () => {},
  });
  const funding = await service.balance({ sender: {}, senderFrame: {} }, [
    '56'.repeat(32),
  ]);
  assert.equal(funding?.balanceAtomic, '20000');
  assert.equal(funding?.channelBlocker, undefined);
});
