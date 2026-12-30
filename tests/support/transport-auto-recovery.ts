import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { TestContext } from 'node:test';

import { resolveDiscoveredSeller } from '@gyblos/buyer/discovery';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { relayAllowed } from '@gyblos/buyer/free-selection';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { sessionDestination } from '@gyblos/buyer/session-manager';
import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BUYER_TRANSPORT, type BuyerTransport } from '@gyblos/config/network';
import { SELLER_BADGES } from '@gyblos/core/constants';
import type { PaidSellerReceiptInput } from '@gyblos/core/receipts';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { routeBuyerPeers } from '@gyblos/node/peer';
import type { BuyerReceiptEvidence } from '@gyblos/node/receipts';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  CONTROL_RECORD_VERSION,
  DATA_RETENTION,
  ENGINE_KINDS,
  FREE_CHAT_ROLES,
  PUBLIC_PRESENCE_STATE,
  PUBLIC_RECORD_KINDS,
  V2_PRICING,
} from '@gyblos/protocol/constants';
import type { InferenceOfferV2 } from '@gyblos/protocol/control-types';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
import type { BuyerConnection, BuyerEndpoint } from '@gyblos/protocol/peer';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import type { Signer } from '@gyblos/protocol/signing';
import { createHttpsBuyer } from '@gyblos/transport-https';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import { blockTestMeter, configureBlockEngine } from './batch-block-product';
import { discoveryHome } from './buyer-discovery';
import { INDEX_ORIGIN, indexHarness } from './discovery-index-fixture';
import { HTTPS_TEST_ORIGIN, peerIdentity } from './https-peer';
import { peer, primary } from './https-recovery';
import { multisellerSession } from './multiseller-session';
import { endpoint } from './native-fixture';

const { AUTO, HTTPS, IROH } = BUYER_TRANSPORT;
type Route = typeof HTTPS | typeof IROH;

async function listing(
  offer: InferenceOfferV2,
  signer: Signer,
  now: () => number,
) {
  const index = await indexHarness('memory', { now });
  assert.ok(index);
  const {
    owner,
    nodeId,
    network,
    mint: asset,
    selection,
    reasoning,
    prices,
  } = offer;
  const identity = { owner, nodeId };
  const catalog = await signPublicV2(
    {
      ...identity,
      kind: PUBLIC_RECORD_KINDS.CATALOG,
      schemaVersion: CONTROL_RECORD_VERSION,
      issuedAt: now(),
      expiresAt: now() + 600000,
      sequence: 1,
      models: [
        {
          ...selection,
          contextTokens: offer.model.contextTokens,
          pricing: { network, asset, unit: V2_PRICING.unit, ...prices },
          reasoning: [reasoning],
        },
      ],
      dataPolicy: { retention: DATA_RETENTION.NONE },
    },
    signer,
  );
  assert.equal((await index.publish(catalog)).status, 201);
  const catalogDigest = await catalogDigestV2(catalog.record);
  let sequence = 1;
  const announce = async (route: BuyerTransport) => {
    const presence = await signPublicV2(
      {
        ...identity,
        kind: PUBLIC_RECORD_KINDS.PRESENCE,
        schemaVersion: CONTROL_RECORD_VERSION,
        issuedAt: now(),
        expiresAt: now() + 90000,
        sequence: ++sequence,
        state: PUBLIC_PRESENCE_STATE,
        catalogDigest,
      },
      signer,
    );
    const httpsProof =
      route === IROH
        ? undefined
        : await sellerHttpsProof(
            presence,
            HTTPS_TEST_ORIGIN,
            signer,
            route === AUTO,
          );
    assert.equal((await index.publish(presence, { httpsProof })).status, 201);
  };
  await announce(AUTO);
  const config: BuyerSelectionConfig = {
    discovery: { baseUrl: INDEX_ORIGIN + '/v1', transport: AUTO, maxPages: 1 },
    sellers: [
      { ...identity, relayUrl: null, directAddresses: [], manualTrust: false },
    ],
    request: {
      network,
      asset,
      selection,
      reasoning,
      maxAtomic: offer.maxAtomic,
      maxTokens: offer.maxTokens,
      lowestReasoning: null,
      priceCeilings: prices,
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [DATA_RETENTION.NONE],
    },
  };
  let reads = 0;
  const fetch: DiscoveryFetch = (url, init) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, INDEX_ORIGIN);
    assert.equal(parsed.searchParams.get('transport'), AUTO);
    reads++;
    return index.call(parsed.pathname + parsed.search, init);
  };
  return { config, catalogDigest, announce, fetch, reads: () => reads };
}

async function peers(cleanup: AsyncDisposableStack, from: Route) {
  const protocols = [SESSION_BLOCKS.windowAlpn];
  const sellerSecret = randomBytes(32);
  const buyerSecret = randomBytes(32);
  const secure = await peer(cleanup, sellerSecret, protocols);
  const https = createHttpsBuyer(await peerIdentity(buyerSecret), secure.dial);
  cleanup.defer(() => https.close());
  const native = await endpoint([...sellerSecret], protocols);
  cleanup.defer(() => native.close());
  const direct = await endpoint([...buyerSecret], protocols);
  cleanup.defer(() => direct.close());
  const attempts: Route[] = [];
  const connected: Route[] = [];
  const active = new Set<BuyerConnection>();
  let online = from;
  function observe(route: Route): BuyerEndpoint {
    return {
      id: https.id,
      boundSockets: () => [],
      close: async () => {},
      async connect(target, protocol) {
        attempts.push(route);
        assert.equal(
          Buffer.from(protocol).toString(),
          SESSION_BLOCKS.windowAlpn,
        );
        assert.equal(target.id().toString(), secure.seller.nodeId);
        if (route === IROH) assert.equal(target.relayUrl(), primaryRelayUrl());
        else assert.equal(target.httpsOrigin, HTTPS_TEST_ORIGIN);
        if (route !== online) throw new Error('Synthetic transport outage');
        const connection =
          route === HTTPS
            ? await https.connect(target, protocol)
            : await direct.connect(native.addr(), protocol);
        connected.push(route);
        active.add(connection);
        const forget = () => active.delete(connection);
        void connection.closed().then(forget, forget);
        return connection;
      },
    };
  }
  return {
    seller: secure.seller,
    buyerNodeId: https.id().toString(),
    servers: [secure.server, native],
    attempts,
    connected,
    router() {
      const router = routeBuyerPeers(AUTO, observe(HTTPS), async () =>
        observe(IROH),
      );
      cleanup.defer(() => router.close());
      return router;
    },
    cut() {
      assert.ok(active.size);
      online = from === HTTPS ? IROH : HTTPS;
      for (const connection of active) connection.close(0n, []);
    },
  };
}

export async function autoRecovery(t: TestContext, from: Route) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External request forbidden'),
  );
  const wire = await peers(cleanup, from);
  const {
    buyerNodeId,
    seller: { nodeId, signer },
  } = wire;
  const rig = await multisellerSession(
    { buyerNodeId, sellers: [nodeId] },
    undefined,
    undefined,
    undefined,
    undefined,
    2,
  );
  cleanup.defer(() => rm(rig.a.root, { recursive: true, force: true }));
  cleanup.defer(rig.close);
  const offer = rig.offers[0]!;
  configureBlockEngine(offer);
  const { now } = rig.a;
  t.mock.method(Date, 'now', now);
  const home = await discoveryHome();
  cleanup.defer(home.close);
  const index = await listing(offer.base, signer, now);
  const buyer: BuyerReceiptEvidence[] = [];
  const seller: PaidSellerReceiptInput[] = [];
  const observed = primary(rig, wire.cut, () => ({
    engineKind: ENGINE_KINDS.OLLAMA,
    publisher: {
      publish: (row) => {
        seller.push(row);
      },
    },
  }));
  const service = serveSellerTransport(
    wire.servers,
    { free: undefined, batchSessions: observed.transport },
    {
      relayOnly: false,
      limits: {
        transport: TRANSPORT_LIMITS,
        maxFreeBuyers: 1,
        maxConcurrentRequests: 2,
      },
    },
  );
  cleanup.defer(service.close);
  async function open() {
    const discovery = await buyerDiscoveryState(home.environment);
    const destination = sessionDestination(
      { prepared: { config: index.config, discovery }, relayOnly: false },
      { selections: new Map() },
      (input, target, options) =>
        resolveDiscoveredSeller(input, target, {
          ...options,
          fetch: index.fetch,
          now,
        }),
    );
    const pool = createBuyerSessionPool({
      ...rig.options,
      endpoint: wire.router(),
      destination,
      transport: { relayAllowed },
      openingSupportsBlocks: true,
      meter: blockTestMeter,
      async verify(quote) {
        const verified = await verifyOfferV2(quote, {
          nodeId,
          owner: rig.a.terms.owner,
          now: now(),
        });
        assert.equal(verified.catalogDigest, index.catalogDigest);
        assert.equal(verified.buyerNodeId, buyerNodeId);
        assert.equal(verified.blockWindow, 2);
      },
      receipt: (row) => {
        buyer.push(row);
      },
    });
    cleanup.defer(() => pool.close());
    return pool;
  }
  let pool = await open();
  return {
    buyer,
    seller,
    observed,
    connected: wire.connected,
    attempts: wire.attempts,
    reads: index.reads,
    calls: rig.a.calls,
    generations: offer.generations,
    ask: async (id: number) =>
      pool.execute(
        await offer.quote(id, { catalogDigest: index.catalogDigest }),
        {
          ...offer.input,
          messages: [
            { role: FREE_CHAT_ROLES.USER, content: 'synthetic-' + id },
          ],
        },
        t.signal,
      ),
    row: async () => (await rig.options.inspect())[0]!,
    recover: () => pool.unresolved(nodeId),
    async restart(route: BuyerTransport) {
      await pool.close();
      await observed.restart();
      await index.announce(route);
      pool = await open();
    },
    settle: () => pool.closeChannel(nodeId, t.signal),
  };
}
