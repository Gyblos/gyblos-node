// Paid listings priced in devnet USDC appear in the desktop catalog next to free ones, grouped apart, each
// group with its cheapest price. Signed synthetic announcements; no real index, wallets or inference.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import {
  CATALOG_STATE,
  NETWORK_CATALOG,
  parseNetworkCatalog,
} from '@gyblos/desktop/network-catalog';
import {
  CATALOG_DIAGNOSTICS,
  readAnnouncements,
} from '@gyblos/desktop/network-catalog-reader';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import {
  DISCOVERY_NOW,
  discoverySeller,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';
import { PUBLIC_TEST_NOW } from './support/public-records';

// One seller of qwen3:0.6b at this price, in atomic devnet USDC per million tokens.
async function priced(input: string, output: string, modelId = 'qwen3:0.6b') {
  const source = await discoverySeller({ modelId });
  const catalog = {
    ...source.catalog,
    models: source.catalog.models.map((model) => ({
      ...model,
      pricing: {
        ...model.pricing,
        network: DEVNET,
        asset: DEVNET_USDC,
        inputAtomicPerMtok: input,
        outputAtomicPerMtok: output,
      },
    })),
  };
  return {
    modelId: catalog.models[0]!.modelId,
    signed: {
      catalog: await signPublicV2(catalog, source.signer),
      presence: await source.presenceFor(catalog),
    },
  };
}

void test('desktop announcements show paid USDC listings apart from free ones, with each seller’s own prices', async () => {
  const { announcedModels } = await import('@gyblos/desktop/announced-models');
  const free = await priced('0', '0');
  const pricey = await priced('90000', '150000');
  const cheap = await priced('52000', '208000');
  const snapshot = await readAnnouncements(
    async () =>
      jsonResponse(
        200,
        sellersBody([free.signed, pricey.signed, cheap.signed]),
      ),
    'qwen3:0.6b',
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
  assert.equal(snapshot.state, CATALOG_STATE.READY);
  assert.deepEqual(
    snapshot.models.map((model) => [
      model.announcements,
      model.inputAtomicPerMtok,
      model.outputAtomicPerMtok,
    ]),
    [
      [1, '0', '0'],
      [1, '90000', '150000'],
      [1, '52000', '208000'],
    ],
  );
  assert.deepEqual(parseNetworkCatalog(snapshot), snapshot);
  const models = announcedModels(snapshot, DISCOVERY_NOW);
  assert.deepEqual(
    models.map((model) => [model.free, model.input, model.output]),
    [
      [true, 0, 0],
      [false, 0.09, 0.15],
      [false, 0.052, 0.208],
    ],
  );
  assert.notEqual(models[0]?.id, models[1]?.id);
  // A price that is not canonical decimal text, or a free flag that disagrees with the price, breaks the
  // IPC contract.
  assert.equal(
    parseNetworkCatalog({
      ...snapshot,
      models: [{ ...snapshot.models[1], free: true }],
    }).state,
    CATALOG_STATE.ERROR,
  );
  assert.equal(
    parseNetworkCatalog({
      ...snapshot,
      models: [{ ...snapshot.models[1], inputAtomicPerMtok: '0x10' }],
    }).state,
    CATALOG_STATE.ERROR,
  );
});

void test('paid listings that charge zero on opposite sides stay separate, never shown as free', async () => {
  const { announcedModels } = await import('@gyblos/desktop/announced-models');
  const free = await priced('0', '0');
  const outputOnly = await priced('0', '500000');
  const inputOnly = await priced('500000', '0');
  const snapshot = await readAnnouncements(
    async () =>
      jsonResponse(
        200,
        sellersBody([free.signed, outputOnly.signed, inputOnly.signed]),
      ),
    'qwen3:0.6b',
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
  assert.deepEqual(
    snapshot.models.map((model) => [
      model.free,
      model.announcements,
      model.inputAtomicPerMtok,
      model.outputAtomicPerMtok,
    ]),
    [
      [true, 1, '0', '0'],
      // The first of two equally priced listings is kept whole; sides are never mixed into "0" and "0".
      [false, 1, '0', '500000'],
      [false, 1, '500000', '0'],
    ],
  );
  const models = announcedModels(snapshot, DISCOVERY_NOW);
  assert.deepEqual(
    models.map((model) => model.free),
    [true, false, false],
  );
  assert.equal(new Set(models.map((model) => model.id)).size, 3);
});

void test('an offer handle resolves only to its live seller and terms in the main process', async () => {
  const { createCatalogSession } =
    await import('@gyblos/desktop/network-catalog-session');
  const first = await priced('10', '20');
  const second = await priced('10', '20');
  let now = DISCOVERY_NOW;
  const catalog = createCatalogSession(
    async () => jsonResponse(200, sellersBody([first.signed, second.signed])),
    () => now,
    new AbortController().signal,
  );
  const snapshot = await catalog.lookup('qwen3:0.6b');
  const [a, b] = snapshot.models;
  assert.ok(a?.offerId && b?.offerId);
  assert.notEqual(a.offerId, b.offerId);
  assert.equal(
    catalog.resolve(b.offerId)?.nodeId,
    second.signed.catalog.record.nodeId,
  );
  assert.equal(catalog.resolve('missing'), undefined);
  now = b.expiresAt;
  assert.equal(catalog.resolve(b.offerId), undefined);
});
void test('a paid price too small for two decimals keeps its digits instead of reading $0.00', async () => {
  const { usdPerMtok, priceRange } =
    await import('@gyblos/desktop/model-price');
  assert.equal(usdPerMtok(0), '$0.00');
  assert.equal(usdPerMtok(0.12), '$0.12');
  assert.equal(usdPerMtok(0.004999), '$0.004999');
  assert.equal(usdPerMtok(0.000001), '$0.000001');
  assert.equal(priceRange({ input: 0.0001, output: 0.15 }), '$0.0001 / $0.15');
});

void test('the buyer validates the selected seller and rejects expired terms before quoting', async () => {
  const { parseBuyerSellerChoice } = await import('@gyblos/protocol/buyer-api');
  const example = await priced('5', '9');
  const { nodeId, owner } = example.signed.catalog.record;
  const choice = {
    nodeId,
    owner,
    modelId: 'qwen3-0.6b',
    variant: null,
    quantization: null,
    contextTokens: 2048,
    inputAtomicPerMtok: '5',
    outputAtomicPerMtok: '9',
    expiresAt: DISCOVERY_NOW + 1,
  };
  assert.deepEqual(parseBuyerSellerChoice(choice, DISCOVERY_NOW), choice);
  assert.throws(() => parseBuyerSellerChoice(choice, choice.expiresAt));
  assert.throws(() =>
    parseBuyerSellerChoice({ ...choice, relayUrl: 'invalid' }, DISCOVERY_NOW),
  );
});

void test('opening chat discovers free and paid sellers of the same model without a lookup', async () => {
  const { createCatalogSession } =
    await import('@gyblos/desktop/network-catalog-session');
  const { announcedModels, chatNetworkOptions, networkModelGroups } =
    await import('@gyblos/desktop/announced-models');
  const free = await priced('0', '0');
  const paid = await priced('52000', '208000');
  const requests: string[] = [];
  const session = createCatalogSession(
    async (url) => {
      requests.push(new URL(url).pathname);
      return new URL(url).pathname.endsWith('/models')
        ? jsonResponse(200, {
            models: [{ id: 'qwen3:0.6b', sellers: 2 }],
            generatedAt: DISCOVERY_NOW,
          })
        : jsonResponse(200, sellersBody([free.signed, paid.signed]));
    },
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
  const listings = chatNetworkOptions(
    announcedModels(await session.browse(), DISCOVERY_NOW),
  );
  assert.deepEqual(
    listings.map((row) => [row.name, row.free, row.input, row.output]),
    [
      ['qwen3:0.6b', true, 0, 0],
      ['qwen3:0.6b', false, 0.052, 0.208],
    ],
  );
  assert.equal(
    session.resolve(listings[1]?.offerId ?? '')?.nodeId,
    paid.signed.catalog.record.nodeId,
  );
  const groups = networkModelGroups(listings);
  assert.deepEqual([...groups], [['qwen3:0.6b', listings]]);
  await session.browse();
  assert.deepEqual(requests, ['/v1/models', '/v1/sellers']);
});

void test('an exact-model lookup retains a verified paid seller from a later page and binds its funding inspection', async () => {
  const { createCatalogSession } =
    await import('@gyblos/desktop/network-catalog-session');
  const expensive = await priced('100001', '200000');
  const affordable = await priced('100000', '200000');
  const controller = new AbortController();
  const session = createCatalogSession(
    async (url) => {
      const cursor = new URL(url).searchParams.get('cursor');
      return jsonResponse(
        200,
        cursor === null
          ? sellersBody([expensive.signed], 'next-page')
          : sellersBody([affordable.signed]),
      );
    },
    () => DISCOVERY_NOW,
    controller.signal,
  );
  try {
    const result = await session.lookup(expensive.modelId);
    const offer = result.models.find(
      (item) => item.inputAtomicPerMtok === '100000',
    );
    assert.ok(offer?.offerId);
    assert.equal(
      session.resolve(offer.offerId)?.nodeId,
      affordable.signed.catalog.record.nodeId,
    );
    assert.equal(result.truncated, false);
  } finally {
    controller.abort();
  }
});

void test('a repeated cursor cannot discard or double-count a signed listing or allow an endless model lookup', async () => {
  const { createCatalogSession } =
    await import('@gyblos/desktop/network-catalog-session');
  const free = await priced('0', '0');
  let pages = 0;
  const stop = new AbortController();
  const session = createCatalogSession(
    async () => {
      pages++;
      return jsonResponse(200, sellersBody([free.signed], 'unchanged'));
    },
    () => DISCOVERY_NOW,
    stop.signal,
  );
  try {
    const result = await session.lookup(free.modelId);
    assert.equal(result.truncated, true);
    assert.equal(result.models[0]?.announcements, 1);
    assert.equal(pages, 2);
  } finally {
    stop.abort();
  }
});

void test('the registered Auto IPC channel retains a visible manual search offer for a different model', async () => {
  const { createCatalogSession } =
    await import('@gyblos/desktop/network-catalog-session');
  const manual = await priced('1', '2', 'synthetic-manual-model');
  const automatic = await priced('3', '4');
  const stop = new AbortController();
  const search = createCatalogSession(
    async (url) =>
      jsonResponse(
        200,
        sellersBody([
          new URL(url).searchParams.get('model') === manual.modelId
            ? manual.signed
            : automatic.signed,
        ]),
      ),
    () => DISCOVERY_NOW,
    stop.signal,
  );
  const { registerCatalogHandlers } =
    await import('@gyblos/desktop/network-catalog-handlers');
  type Handler = Parameters<Parameters<typeof registerCatalogHandlers>[0]>[1];
  const routes = new Map<string, Handler>();
  const event = { sender: {}, senderFrame: {} };
  registerCatalogHandlers(
    (channel, handler) => routes.set(channel, handler),
    search,
    {
      contents: event.sender,
      mainFrame: () => event.senderFrame,
      destroyed: () => false,
    },
  );
  try {
    const manualId = (
      await routes.get(NETWORK_CATALOG.LOOKUP_CHANNEL)!(event, manual.modelId)
    ).models[0]?.offerId;
    assert.ok(manualId);
    const autoId = (
      await routes.get(NETWORK_CATALOG.AUTO_LOOKUP_CHANNEL)!(
        event,
        automatic.modelId,
      )
    ).models[0]?.offerId;
    assert.ok(autoId);
    const rejected = await routes.get(NETWORK_CATALOG.AUTO_LOOKUP_CHANNEL)!(
      { ...event, senderFrame: {} },
      manual.modelId,
    );
    assert.equal(rejected.state, CATALOG_STATE.ERROR);
    assert.equal(
      search.resolve(manualId)?.nodeId,
      manual.signed.catalog.record.nodeId,
    );
    assert.equal(
      search.resolve(autoId)?.nodeId,
      automatic.signed.catalog.record.nodeId,
    );
  } finally {
    stop.abort();
  }
});

void test('failed continuation pages keep verified listings and emit one content-free failure even if the sink fails', async () => {
  const { createCatalogSession } =
    await import('@gyblos/desktop/network-catalog-session');
  const found = await priced('1', '2');
  const stop = new AbortController();
  const records: string[] = [];
  const canary = 'SECRET-synthetic-catalog';
  const session = createCatalogSession(
    async (url) => {
      if (new URL(url).searchParams.has('cursor')) throw new Error(canary);
      return jsonResponse(200, sellersBody([found.signed], canary));
    },
    () => DISCOVERY_NOW,
    stop.signal,
    (record) => {
      assert.equal(record.code, CATALOG_DIAGNOSTICS.code);
      assert.equal(record.phase, CATALOG_DIAGNOSTICS.phase);
      records.push(JSON.stringify(record));
      throw new Error(canary);
    },
  );
  try {
    const result = await session.lookup(found.modelId, true);
    assert.equal(result.truncated, true);
    assert.equal(result.models.length, 1);
    assert.equal(records.length, 1);
    assert.ok(
      !records[0]?.includes(canary) && !records[0]?.includes(found.modelId),
    );
  } finally {
    stop.abort();
  }
});

async function pagedOffer() {
  const { createCatalogSession, createOfferResolver } =
    await import('@gyblos/desktop/network-catalog-session');
  const source = await discoverySeller({
    modelId: 'synthetic-paged-model',
    presenceLifetimeMs: 1_000,
  });
  const listing = (input: string, sequence: number) => ({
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
  });
  const announce = async (input: string, sequence: number) => {
    const catalog = listing(input, sequence);
    const presence = await source.presenceFor(catalog, sequence + 1);
    return { catalog: await signPublicV2(catalog, source.signer), presence };
  };
  let entry = await announce('26000', 1);
  const other = await priced('1', '2', 'synthetic-paged-model');
  let clock = DISCOVERY_NOW;
  const searches: string[] = [];
  const held = new Map<string, Promise<void>>();
  const respond = async (url: string) => {
    const target = new URL(url);
    if (target.pathname.endsWith('/models'))
      return jsonResponse(200, {
        models: [{ id: 'synthetic-paged-model', sellers: 2 }],
        generatedAt: clock,
      });
    const model = target.searchParams.get('model') ?? '';
    await held.get(model);
    if (model !== 'synthetic-paged-model')
      return jsonResponse(200, sellersBody([]));
    return jsonResponse(
      200,
      target.searchParams.get('cursor') === null
        ? sellersBody([other.signed], 'next-page')
        : sellersBody([entry]),
    );
  };
  const stop = new AbortController();
  const browse = createCatalogSession(respond, () => clock, stop.signal);
  const search = createCatalogSession(
    async (url) => {
      searches.push(new URL(url).searchParams.get('model') ?? '');
      return respond(url);
    },
    () => clock,
    stop.signal,
  );
  const offer = (await search.lookup('synthetic-paged-model')).models.find(
    (item) => item.inputAtomicPerMtok === '26000',
  );
  assert.ok(offer?.offerId);
  return {
    offerId: offer.offerId,
    nodeId: entry.catalog.record.nodeId,
    search,
    searches,
    held,
    current: createOfferResolver(browse, search),
    stop,
    async expireAndRenew(input = '26000') {
      clock = PUBLIC_TEST_NOW + 5_000;
      const next = await announce(input, 3);
      const record = next.presence.record;
      if (record.kind !== PUBLIC_RECORD_KINDS.PRESENCE)
        throw new Error('Expected a presence record.');
      entry = {
        catalog: next.catalog,
        presence: await signPublicV2(
          {
            ...record,
            issuedAt: PUBLIC_TEST_NOW + 2_000,
            expiresAt: PUBLIC_TEST_NOW + 62_000,
          },
          source.signer,
        ),
      };
    },
  };
}

void test('a selected later-page offer whose listing expired is found again when its seller renews it', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expireAndRenew();
    assert.equal(paged.search.resolve(paged.offerId), undefined);
    assert.equal((await paged.current(paged.offerId))?.nodeId, paged.nodeId);
  } finally {
    paged.stop.abort();
  }
});

void test('an offer id the search never listed starts no search request', async () => {
  const paged = await pagedOffer();
  try {
    await paged.expireAndRenew();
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
    await paged.expireAndRenew('30000');
    assert.equal(await paged.current(paged.offerId), undefined);
  } finally {
    paged.stop.abort();
  }
});

void test('refreshing an expired offer never replaces a search for another model already in flight', async () => {
  const paged = await pagedOffer();
  let release = () => {};
  paged.held.set(
    'synthetic-other-model',
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await paged.expireAndRenew();
    const pending = paged.search.lookup('synthetic-other-model');
    const before = paged.searches.length;
    assert.equal(await paged.current(paged.offerId), undefined);
    assert.equal(paged.searches.length, before);
    release();
    const result = await pending;
    assert.equal(result.query, 'synthetic-other-model');
    assert.notEqual(result.state, CATALOG_STATE.ERROR);
  } finally {
    release();
    paged.stop.abort();
  }
});
