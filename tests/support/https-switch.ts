import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BUYER_TRANSPORT } from '@gyblos/config/network';
import type { PaidSellerReceiptInput } from '@gyblos/core/receipts';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { routeBuyerPeers } from '@gyblos/node/peer';
import type { BuyerReceiptEvidence } from '@gyblos/node/receipts';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { ENGINE_KINDS, FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type {
  BuyerConnection,
  BuyerEndpoint,
  PeerAddress,
  SellerEndpoint,
} from '@gyblos/protocol/peer';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { createHttpsBuyer } from '@gyblos/transport-https';
import { endpointProtocols } from '@gyblos/transport-iroh/endpoint';

import { blockTestMeter, configureBlockEngine } from './batch-block-product';
import { peerIdentity } from './https-peer';
import { peer, primary } from './https-recovery';
import { multisellerSession } from './multiseller-session';
import { endpoint } from './native-fixture';

const { HTTPS, IROH } = BUYER_TRANSPORT;
type Route = typeof HTTPS | typeof IROH;

function link(nodeId: string, window: boolean) {
  const active = new Set<BuyerConnection>();
  const attempts: Route[] = [];
  let online = true;
  return {
    attempts,
    cut() {
      assert.ok(active.size);
      online = false;
      for (const connection of active) connection.close(0n, []);
    },
    restore() {
      online = true;
    },
    observe(route: Route, buyer: BuyerEndpoint | undefined): BuyerEndpoint {
      return {
        id: () => nodeId,
        boundSockets: () => buyer?.boundSockets() ?? [],
        close: async () => {},
        async connect(target, alpn) {
          attempts.push(route);
          assert.equal(
            Buffer.from(alpn).toString(),
            window ? SESSION_BLOCKS.windowAlpn : BATCH_CHANNEL.alpn,
          );
          assert.ok(buyer);
          assert.equal(buyer.id().toString(), nodeId);
          if (!online) throw new Error('Synthetic outage');
          const connection = await buyer.connect(target, alpn);
          active.add(connection);
          void connection.closed().then(
            () => active.delete(connection),
            () => active.delete(connection),
          );
          return connection;
        },
      };
    },
  };
}

async function topology(
  cleanup: AsyncDisposableStack,
  from: Route,
  to: Route,
  window: boolean,
) {
  const protocols = endpointProtocols({
    http: false,
    batchSessions: true,
    batchBlocks: true,
    blockWindow: window,
  });
  const buyerKey = randomBytes(32);
  const sellerKey = randomBytes(32);
  const buyer = await peerIdentity(buyerKey);
  const seller = await peerIdentity(sellerKey);
  const wire = link(buyer.nodeId, window);
  const servers: SellerEndpoint[] = [];
  const routes = new Set([from, to]);
  const secure = routes.has(HTTPS)
    ? await peer(cleanup, sellerKey, protocols)
    : undefined;
  const http = secure && createHttpsBuyer(buyer, secure.dial);
  if (secure && http) {
    servers.push(secure.server);
    cleanup.defer(() => http.close());
  }
  const native = routes.has(IROH)
    ? await endpoint([...sellerKey], protocols)
    : undefined;
  if (native) {
    servers.push(native);
    cleanup.defer(() => native.close());
  }
  const direct = native && (await endpoint([...buyerKey], protocols));
  if (direct) cleanup.defer(() => direct.close());
  const directAddresses = native?.addr().directAddresses() ?? [];
  const address: PeerAddress = {
    id: () => seller.nodeId,
    relayUrl: () => null,
    directAddresses: () => [...directAddresses],
    irohAvailable: !!native,
    httpsOrigin: secure?.destination.httpsOrigin,
  };
  return {
    buyer,
    seller,
    servers,
    address,
    wire,
    connect: (mode: Route) => {
      const router = routeBuyerPeers(
        mode,
        wire.observe(HTTPS, http),
        async () => wire.observe(IROH, direct),
      );
      cleanup.defer(() => router.close());
      return router;
    },
  };
}

export async function setup(
  t: TestContext,
  from: Route,
  to: Route,
  window = false,
) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const n = await topology(cleanup, from, to, window);
  const rig = await multisellerSession(
    {
      buyerNodeId: n.buyer.nodeId,
      sellers: [n.seller.nodeId],
    },
    undefined,
    undefined,
    undefined,
    undefined,
    window ? 2 : undefined,
  );
  if (window) configureBlockEngine(rig.offers[0]!);
  cleanup.defer(() => rm(rig.a.root, { recursive: true, force: true }));
  cleanup.defer(rig.close);
  t.mock.method(Date, 'now', rig.a.now);
  const buyer: BuyerReceiptEvidence[] = [];
  const seller: PaidSellerReceiptInput[] = [];
  const observed = primary(rig, n.wire.cut, () => ({
    engineKind: ENGINE_KINDS.OLLAMA,
    publisher: {
      publish: (input) => {
        seller.push(input);
      },
    },
  }));
  const service = serveSellerTransport(
    n.servers,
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
  const make = (route: Route) => {
    const pool = createBuyerSessionPool({
      ...rig.options,
      endpoint: n.connect(route),
      destination: () => (window ? async () => ({ ...n.address }) : n.address),
      ...(window && { meter: blockTestMeter, openingSupportsBlocks: true }),
      receipt: (evidence) => {
        buyer.push(evidence);
      },
    });
    cleanup.defer(() => pool.close());
    return pool;
  };
  let pool = make(from);
  const offer = rig.offers[0]!;
  return {
    buyer,
    seller,
    rig,
    observed,
    wire: n.wire,
    address: n.address,
    connect: n.connect,
    buyerNodeId: n.buyer.nodeId,
    sellerNodeId: n.seller.nodeId,
    ask: async (id: number, onDelta?: (text: string) => Promise<void>) =>
      pool.execute(
        await offer.quote(id, window ? { blockWindow: 2 } : {}),
        {
          ...offer.input,
          messages: [
            { role: FREE_CHAT_ROLES.USER, content: 'synthetic-' + id },
          ],
        },
        t.signal,
        onDelta,
      ),
    row: async () => (await rig.options.inspect())[0]!,
    recover: () => pool.unresolved(n.seller.nodeId),
    async restart() {
      await pool.close();
      await observed.restart();
      n.wire.restore();
      pool = make(to);
    },
    settle: () => pool.closeChannel(n.seller.nodeId, t.signal),
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;
export function receipts(f: Fixture, n: number, amount = 40) {
  assert.equal(f.buyer.length, n);
  assert.equal(f.seller.length, n);
  const ids = new Set<string>();
  for (let i = 0; i < n; i++) {
    const a = f.buyer[i]!;
    const b = f.seller[i]!;
    for (const context of [a.context, b.record]) {
      assert.equal(context.buyerNodeId, f.rig.a.terms.buyerNodeId);
      assert.equal(context.sellerNodeId, f.rig.a.terms.sellerNodeId);
      assert.equal(context.owner, f.rig.a.terms.owner);
    }
    assert.equal(a.context.requestId, b.record.requestId);
    assert.equal(a.context.requestDigest, b.record.requestDigest);
    ids.add(b.record.requestDigest);
    assert.deepEqual(a.payment, b.payment);
    assert.equal(b.payment.amountAtomic, String(amount));
    assert.equal(
      b.payment.channel?.channelId,
      f.rig.a.seller().snapshot().channelId,
    );
    assert.equal(b.payment.channel?.baseAtomic, String(i * amount));
    assert.equal(b.payment.channel?.cumulativeAtomic, String((i + 1) * amount));
  }
  assert.equal(ids.size, n);
}
