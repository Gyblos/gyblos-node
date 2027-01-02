import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { createSignableMessage } from '@solana/kit';

import { createBuyerControlClient } from '@gyblos/buyer/control';
import { TRANSPORT_LIMITS } from '@gyblos/config';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createSellerControlService } from '@gyblos/node/control';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { CONTROL_ALPN, ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type {
  BuyerConnection,
  BuyerEndpoint,
  PeerAddress,
  SellerConnection,
  SellerEndpoint,
} from '@gyblos/protocol/peer';
import { signPublicV2 } from '@gyblos/protocol/public-v2';
import type { Signer } from '@gyblos/protocol/signing';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';
import { createControlTransport } from '@gyblos/transport-iroh/control-client';
import { selectedRoute } from '@gyblos/transport-iroh/paths';

import { batchOfferFixture } from './batch-iroh-offer';
import { batchNativeFinancial } from './batch-native';
import { controlFixture } from './control-fixture';
import { peerIdentity, peerPair } from './https-peer';
import { endpoint, within } from './native-fixture';
import { NATIVE_CAPABILITY } from './native-runtime';

export type Protocol = 'https' | 'iroh';
interface Pair {
  expectedRoute: typeof TRANSPORT_ROUTES.HTTPS | typeof TRANSPORT_ROUTES.DIRECT;
  client: BuyerEndpoint;
  server: SellerEndpoint;
  destination: PeerAddress;
  signer: Signer;
  close(): Promise<void>;
}
async function pair(home: string, protocol: Protocol): Promise<Pair> {
  const alpns = [CONTROL_ALPN, BATCH_CHANNEL.alpn];
  if (protocol === 'https') {
    const peers = await peerPair(home, alpns);
    return {
      ...peers,
      signer: peers.seller.signer,
      expectedRoute: TRANSPORT_ROUTES.HTTPS,
    };
  }
  const sdk = NATIVE_CAPABILITY.sdk;
  assert.ok(sdk);
  const secret = randomBytes(32);
  const identity = await peerIdentity(secret);
  const server = await endpoint([...secret], alpns);
  const client = await endpoint(undefined, alpns);
  assert.equal(identity.nodeId, server.id().toString());
  const local = server
    .boundSockets()
    .filter((address) => address.startsWith('127.0.0.1:'));
  assert.ok(local.length);
  const destination = new sdk.EndpointAddr(server.id(), undefined, local);
  return {
    server,
    client,
    destination,
    signer: identity.signer,
    expectedRoute: TRANSPORT_ROUTES.DIRECT,
    async close() {
      await Promise.all([server.close(), client.close()]);
    },
  };
}
async function incoming(server: SellerEndpoint) {
  const request = await server.acceptNext();
  assert.ok(request);
  return (await request.accept()).connect();
}
const bytes = Array.from({ length: 1024 }, (_, i) => i % 256);
async function echo(remote: SellerConnection) {
  const stream = await remote.acceptBi();
  const body = await stream.recv.readToEnd(bytes.length);
  await stream.send.writeAll(body);
  await stream.send.finish();
}
async function exchange(local: BuyerConnection) {
  const stream = await local.openBi();
  await stream.send.writeAll(bytes);
  await stream.send.finish();
  return stream.recv.readToEnd(bytes.length);
}
export async function echoSample(home: string, protocol: Protocol) {
  const peers = await pair(home, protocol);
  try {
    const accept = incoming(peers.server);
    const alpn = [...Buffer.from(CONTROL_ALPN)];
    const start = performance.now();
    const [remote, local] = await within(
      Promise.all([accept, peers.client.connect(peers.destination, alpn)]),
    );
    const connected = performance.now();
    const streams: number[] = [];
    for (let i = 0; i < 5; i++) {
      const begin = performance.now();
      const [, reply] = await within(
        Promise.all([echo(remote), exchange(local)]),
      );
      streams.push(performance.now() - begin);
      assert.deepEqual(reply, bytes);
    }
    assert.equal(selectedRoute(local), peers.expectedRoute);
    assert.equal(remote.remoteId().toString(), peers.client.id().toString());
    assert.equal(local.remoteId().toString(), peers.server.id().toString());
    local.close(0n, []);
    await within(remote.closed());
    return {
      connect: [connected - start],
      firstEcho: [streams[0]!],
      reusedEcho: streams.slice(1),
    };
  } finally {
    await peers.close();
  }
}
type Financial = Awaited<ReturnType<typeof batchNativeFinancial>>;
type Offers = Awaited<ReturnType<typeof batchOfferFixture>>;
async function setupControl(
  peers: Pair,
  financial: Financial,
  offers: Offers,
  now: () => number,
) {
  const { terms, owner } = financial;
  const { base } = offers;
  const source = await controlFixture(false, {
    ...base.prices,
    contextTokens: base.model.contextTokens,
  });
  const catalog = await signPublicV2(
    {
      ...source.catalog,
      owner: terms.owner,
      nodeId: terms.sellerNodeId,
      issuedAt: now(),
      expiresAt: now() + 600000,
      models: source.catalog.models.map((model) => ({
        ...model,
        pricing: {
          ...model.pricing,
          network: terms.network,
          asset: terms.mint,
        },
      })),
    },
    peers.signer,
  );
  const service = createSellerControlService({
    context: {
      ...source.context,
      catalog,
      owner: terms.owner,
      nodeId: terms.sellerNodeId,
      payTo: terms.payTo,
      feePayer: terms.feePayer,
      authorizer: terms.authorizer,
      endpoint: base.endpoint,
      relayOnly: false,
      now,
      readiness: offers.live.readiness,
    },
    ownerSigner: async (value) =>
      (await owner.signMessages([createSignableMessage(value)]))[0]![
        owner.address
      ]!,
    nodeSigner: peers.signer,
  });
  const wire = createControlTransport(
    peers.client,
    peers.destination,
    terms.sellerNodeId,
    { queryMs: service.queryMs },
  );
  const control = createBuyerControlClient(wire, {
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    now,
    relayAllowed: () => false,
  });
  return {
    service,
    quote: () =>
      control.requestOffer({
        ...source.request.params,
        buyer: terms.buyer,
        network: terms.network,
        asset: terms.mint,
        maxTokens: base.maxTokens,
        maxAtomic: base.maxAtomic,
      }),
    async close() {
      await wire.close();
      await wire.settled();
    },
  };
}

async function measureChannel(
  peers: Pair,
  financial: Financial,
  now: () => number,
) {
  const { terms } = financial;
  const offers = await batchOfferFixture(terms, financial.owner, now);
  offers.generate(async (input) => {
    for (const text of 'ok!') await input.onText?.(text);
    return {
      text: 'ok!',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
  const control = await setupControl(peers, financial, offers, now);
  const server = serveSellerTransport(
    peers.server,
    {
      control: control.service,
      free: undefined,
      batchSessions: createSellerBatchSession({
        session: financial.seller(),
        terms,
        now,
        offers: () => [offers.live],
      }),
    },
    {
      relayOnly: false,
      limits: { transport: TRANSPORT_LIMITS, maxFreeBuyers: 1 },
    },
  );
  let dispatch: number | undefined;
  let connects = 0;
  const buyer = createBuyerBatchSession({
    terms,
    buyer: financial.buyer,
    endpoint: {
      id: () => peers.client.id(),
      connect: (remote, alpn) => {
        connects++;
        return peers.client.connect(remote, alpn);
      },
    },
    destination: peers.destination,
    meter: offers.meter,
    now,
    unresolved: async () => false,
    verify: async (quote) => {
      assert.equal(quote.offer.owner, terms.owner);
      assert.equal(quote.offer.nodeId, terms.sellerNodeId);
    },
    observe: financial.observe,
    transport: {
      beforeExecute: (_item, path) => {
        assert.equal(path.route, peers.expectedRoute);
        dispatch = performance.now();
      },
    },
  });
  const series: Record<string, number[]> = {};
  const sent = financial.vm.sends();
  try {
    for (const mode of ['cold', 'warm']) {
      const begin = performance.now();
      const quote = await control.quote();
      const quoted = performance.now();
      let first: number | undefined;
      let last: number | undefined;
      const output: string[] = [];
      dispatch = undefined;
      const result = await buyer.execute(
        quote,
        offers.input,
        undefined,
        async (text) => {
          last = performance.now();
          first ??= last;
          output.push(text);
        },
      );
      const done = performance.now();
      assert.ok(
        first !== undefined && last !== undefined && dispatch !== undefined,
      );
      assert.equal(result.text, 'ok!');
      assert.deepEqual(output, [...result.text]);
      assert.equal(financial.vm.sends(), sent + 1);
      assert.equal(connects, 1);
      assert.ok((await financial.buyer.recoverApproval()) === undefined);
      assert.equal(
        financial.seller().snapshot().cumulativeAtomic,
        mode === 'cold' ? '40' : '80',
      );
      series[mode + '.quote'] = [quoted - begin];
      series[mode + '.prepare'] = [dispatch - quoted];
      series[mode + '.executeFirst'] = [first - dispatch];
      series[mode + '.firstDelta'] = [first - begin];
      series[mode + '.lastDelta'] = [last - begin];
      series[mode + '.approvalTail'] = [done - last];
      series[mode + '.approved'] = [done - begin];
    }
    assert.equal(offers.generations(), 2);
    const settled = await buyer.close();
    assert.equal(settled.chargedAtomic, '80');
    assert.equal(settled.refundedAtomic, '920');
    return series;
  } finally {
    await buyer.disconnect();
    await buyer.settled();
    await control.close();
    await server.close();
  }
}
export async function channelSample(home: string, protocol: Protocol) {
  const peers = await pair(home, protocol);
  const time = Math.floor(Date.now() / 1000) * 1000;
  const now = () => time;
  try {
    const financial = await batchNativeFinancial(
      now,
      {
        buyerNodeId: peers.client.id().toString(),
        sellerNodeId: peers.server.addr().id().toString(),
      },
      { home },
    );
    try {
      return await measureChannel(peers, financial, now);
    } finally {
      await financial.dispose();
    }
  } finally {
    await peers.close();
  }
}
