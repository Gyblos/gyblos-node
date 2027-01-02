import assert from 'node:assert/strict';
import { before, test, type TestContext } from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  CONTROL_CODES,
  EXECUTION_PROFILES,
  FREE_CHAT_ROLES,
  FREE_CREDIT,
  PUBLIC_PRESENCE_STATE,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { cached, fixtureWithPrice } from '../support/cached-price';
import { candidate, exchange, releasedPeer } from '../support/channel-release';
import { restartChannel } from '../support/channel-restart';
import { indexHarness } from '../support/discovery-index-fixture';
import { buyer } from '../support/free-credits-fixture';
import { BUDGET, remaining } from '../support/free-credits-usage-helpers';
import { freeStreamSellerFixture } from '../support/free-stream-seller';
import { welcomeFixture } from '../support/welcome-spending';

type Peer = typeof candidate;
const versions = ['beta21', 'beta22', 'candidate'] as const;
let participants: Record<(typeof versions)[number], Peer>;
before(async () => {
  participants = {
    beta21: await releasedPeer('beta21'),
    beta22: await releasedPeer('beta22'),
    candidate,
  };
});

async function negotiate(client: Peer, server: Peer) {
  const f = await fixtureWithPrice();
  const model = {
    ...f.catalog.models[0]!,
    profiles: ['future-v2', EXECUTION_PROFILES.BASE],
  };
  const sibling = {
    ...model,
    modelId: 'another-model',
    profiles: ['future-v2'],
  };
  const catalog = { ...f.catalog, models: [model, sibling] };
  f.context.blockWindow = 2;
  f.context.catalog = await server.signPublicV2(catalog, f.nodeSigner);
  const digest = await server.catalogDigestV2(catalog);
  assert.deepEqual(
    await client.verifyPublicV2(f.context.catalog, {
      owner: catalog.owner,
      nodeId: catalog.nodeId,
      now: f.context.now(),
    }),
    catalog,
  );
  const index = await indexHarness('memory');
  assert.ok(index);
  const presence = await server.signPublicV2(
    {
      schemaVersion: catalog.schemaVersion,
      kind: PUBLIC_RECORD_KINDS.PRESENCE,
      owner: catalog.owner,
      nodeId: catalog.nodeId,
      sequence: 2,
      issuedAt: catalog.issuedAt,
      expiresAt: catalog.issuedAt + 90000,
      catalogDigest: digest,
      state: PUBLIC_PRESENCE_STATE,
    },
    f.nodeSigner,
  );
  const local = {
    baseUrl: DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET],
    fetch: async (url: string, init: RequestInit) =>
      index.app.fetch(new Request(url, init)),
  };
  for (const record of [f.context.catalog, presence])
    assert.deepEqual(await server.publishRecord({ ...local, record }), {
      ok: true,
    });
  const response = await client.fetchSellers({
    ...local,
    model: model.modelId,
    now: f.context.now,
  });
  assert.equal(response.dropped, 0);
  assert.equal(response.sellers.length, 1);
  const listed = response.sellers[0]!.catalog;
  assert.deepEqual(listed, catalog);
  assert.throws(() => client.baseProfileSelection(listed.models[1]!), {
    code: CONTROL_CODES.MODEL,
  });
  const params = {
    ...f.request.params,
    ...client.baseProfileSelection(listed.models[0]!),
    catalogDigest: await client.catalogDigestV2(listed),
    priceCeilings: cached,
  };
  const query = client.buildOfferQuery(
    f.request.requestId,
    params,
    undefined,
    true,
  );
  const parsed = server.parseOfferQuery(query);
  const quote = await server.createControlQuote(
    parsed,
    f.context,
    f.ownerSigner,
  );
  const offer = await client.acceptControlQuote(quote, query, f.trust());
  assert.deepEqual(offer.prices, cached);
  assert.equal(offer.profile, EXECUTION_PROFILES.BASE);
  if (offer.blockWindow !== undefined) {
    for (const peer of [participants.beta21, participants.beta22])
      await assert.rejects(peer.verifyOfferV2(quote, f.trust()), {
        code: CONTROL_CODES.INVALID,
      });
  }
  assert.equal(offer.requestDigest, await client.controlRequestDigest(query));
  assert.equal(offer.catalogDigest, digest);
  assert.equal(
    offer.blockWindow,
    client === candidate && server === candidate ? 2 : undefined,
  );
  assert.equal(
    query.params.options?.includes(SESSION_BLOCKS.windowOption),
    client === candidate,
  );
  await assert.rejects(
    client.acceptControlQuote(
      quote,
      { ...query, requestId: '2'.repeat(32) },
      f.trust(),
    ),
    { code: CONTROL_CODES.POLICY },
  );
  await assert.rejects(
    server.createControlQuote(
      { ...query, params: { ...query.params, catalogDigest: '0'.repeat(64) } },
      f.context,
      f.ownerSigner,
    ),
    { code: CONTROL_CODES.STALE },
  );
  await assert.rejects(
    client.verifyOfferV2(
      { ...quote, offer: { ...offer, maxTokens: offer.maxTokens - 1 } },
      f.trust(),
    ),
    { code: CONTROL_CODES.SIGNATURE },
  );
}

async function free(
  client: Peer,
  server: Peer,
  signal: AbortSignal,
  stream: boolean,
) {
  const fixture = await freeStreamSellerFixture();
  const { source: f } = fixture;
  f.context.blockWindow = 2;
  const query = client.buildOfferQuery(
    f.request.requestId,
    { ...f.request.params, maxTokens: 10 },
    undefined,
    true,
  );
  const signed = await server.createControlQuote(
    server.parseOfferQuery(query),
    f.context,
    f.ownerSigner,
  );
  const offer = await client.acceptControlQuote(signed, query, f.trust());
  assert.equal(offer.maxAtomic, '0');
  assert.equal(offer.blockWindow, undefined);
  const request = client.buildFreeExecutionRequest(signed, {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
    maxTokens: 10,
  });
  const service = server.createSellerFreeExecution(fixture.options);
  const pieces: string[] = [];
  const result = await exchange(
    client,
    server,
    service,
    request,
    offer.buyerNodeId,
    signal,
    stream
      ? async (part) => {
          pieces.push(part);
        }
      : undefined,
  );
  assert.equal(result.text, 'answer');
  assert.equal(result.usage.cachedInputTokens, undefined);
  assert.equal(pieces.join(''), stream ? result.text : '');
  assert.equal(fixture.calls(), 1);
}

async function promotion(
  client: Peer,
  server: Peer,
  t: TestContext,
  stream: boolean,
  cache: { price?: string } | undefined,
) {
  const fixture = await welcomeFixture(false, false, false, undefined, cache);
  const { credit, request, live, peer, calls } = fixture;
  t.after(() => credit.sqlite.raw.close());
  const { offer } = request.quote;
  const generate = live.engine.generate.bind(live.engine);
  live.engine.generate = async (input) => {
    const reply = await generate(input);
    await input.onText?.('ans');
    await input.onText?.('wer');
    return {
      ...reply,
      usage: { ...reply.usage, inputTokens: 5, cachedInputTokens: 2 },
    };
  };
  const service = fixture.serve(
    undefined,
    undefined,
    server.createSellerFreeOffers,
  );
  const chunks: string[] = [];
  const spend = (available: number) =>
    client.executeWelcome({
      signal: t.signal,
      input: {
        messages: request.input.messages,
        maxTokens: request.input.maxTokens,
      },
      sign: buyer.signer,
      nodeId: offer.nodeId,
      modelId: offer.selection.modelId,
      select: async () => ({ nodeId: offer.nodeId, quote: request.quote }),
      balance: async () => ({
        grant: request.credit!.grant,
        valueUsdMicros: available,
      }),
      beforeExecute() {},
      turn: async () => false,
      onDelta: stream
        ? async (text) => {
            chunks.push(text);
          }
        : undefined,
      async execute(_winner, body, signal, emit) {
        const answer = await exchange(
          client,
          server,
          service,
          body,
          peer,
          signal,
          emit,
        );
        assert.equal(answer.usage.cachedInputTokens, cache ? 2 : undefined);
        return answer;
      },
    });
  await assert.rejects(spend(0), { code: FREE_BUYER_CODES.UNAVAILABLE });
  assert.deepEqual(calls, []);
  assert.equal(credit.dump('credit_reservations').length, 0);
  const result = await spend(remaining(credit));
  assert.equal(result.text, 'answer');
  assert.equal(chunks.join(''), stream ? result.text : '');
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    FREE_CREDIT.reportPath,
  ]);
  const rows = credit.dump('credit_reservations');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, 'reported');
  assert.equal(
    rows[0]?.cached_input_usd_micros_per_million,
    cache ? Number(cache.price ?? offer.prices.inputAtomicPerMtok) : null,
  );
  const cost = cache?.price === '0' ? 16 : 18;
  assert.equal(rows[0]?.reserved_usd_micros, 1000);
  assert.equal(rows[0]?.actual_usd_micros, cost);
  assert.equal(remaining(credit), BUDGET - cost);
}

for (const client of versions) {
  for (const server of versions) {
    const name = client + ' buyer and ' + server + ' seller';
    const peers = () => [participants[client], participants[server]] as const;
    void test(name + ' negotiate a cached base offer via the local index', () =>
      negotiate(...peers()),
    );
    for (const stream of [false, true]) {
      const mode = stream ? 'stream' : 'complete';
      void test(name + ' ' + mode + ' a free generation', (t) =>
        free(...peers(), t.signal, stream),
      );
      for (const [label, cache] of [
        ['without cache negotiation', undefined],
        ['with measured cache at the regular price', {}],
        ['with zero-priced cache', { price: '0' }],
      ] as const)
        void test(
          name + ' ' + mode + ' a promotional generation ' + label,
          (t) => promotion(...peers(), t, stream, cache),
        );
    }
    void test(
      name +
        ' reopen one sequential Iroh channel after a restart into the candidate',
      (t) => restartChannel(...peers(), t.signal),
    );
  }
}
