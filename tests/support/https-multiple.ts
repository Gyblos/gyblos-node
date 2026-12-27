import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { GenerationSlots } from '@gyblos/core/generation-slots';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { batchSessionObserver } from '@gyblos/payments-upto/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { BuyerEndpoint, PeerAddress } from '@gyblos/protocol/peer';
import { createHttpsBuyer } from '@gyblos/transport-https';

import { batchDeferred } from './batch-deferred';
import { batchOfferFixture } from './batch-iroh-offer';
import { peerIdentity, peerPair } from './https-peer';
import { sellerRegistryRig } from './seller-session-registry';

type Offer = Awaited<ReturnType<typeof batchOfferFixture>>;

function sharedEngine(
  offers: Offer,
  cleanup: AsyncDisposableStack,
  capacity: number,
) {
  const slots = new GenerationSlots(capacity);
  const { live } = offers;
  live.reserve = () => {
    const place = slots.take();
    if (!place) return;
    return {
      engine: live.engine,
      readiness: live.readiness,
      release: place.free,
    };
  };
  const hold = () => {
    const entered = batchDeferred<void>();
    const cancelled = batchDeferred<string>();
    const finish = batchDeferred<void>();
    cleanup.defer(finish.resolve);
    let arrivals = 0;
    offers.generate(async (input) => {
      const text = input.messages?.[0]?.content;
      assert.ok(typeof text === 'string');
      input.signal?.addEventListener('abort', () => cancelled.resolve(text), {
        once: true,
      });
      if (++arrivals === capacity) entered.resolve();
      if (arrivals <= capacity) await finish.promise;
      input.signal?.throwIfAborted();
      return {
        text,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: text.length,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    return {
      entered: entered.promise,
      cancelled: cancelled.promise,
      finish: finish.resolve,
    };
  };
  return { slots, hold, generations: offers.generations };
}

type BindNative = typeof import('./native-fixture').endpoint;

async function peers(
  home: string,
  cleanup: AsyncDisposableStack,
  bind?: BindNative,
) {
  const protocols = [BATCH_CHANNEL.alpn];
  const sellerKey = randomBytes(32);
  const directKey = randomBytes(32);
  const pair = await peerPair(home, protocols, sellerKey);
  cleanup.defer(pair.close);
  const other = createHttpsBuyer(await peerIdentity(directKey), pair.dial);
  cleanup.defer(() => other.close());
  const gateway = { endpoint: pair.client, destination: pair.destination };
  const viaHttps = { endpoint: other, destination: pair.destination };
  if (!bind)
    return {
      pair,
      gateway,
      viaHttps,
      direct: viaHttps,
      listeners: pair.server,
    };
  const seller = await bind([...sellerKey], protocols);
  cleanup.defer(() => seller.close());
  const buyer = await bind([...directKey], protocols);
  cleanup.defer(() => buyer.close());
  assert.equal(seller.id().toString(), pair.seller.nodeId);
  assert.equal(buyer.id().toString(), other.id().toString());
  assert.equal(seller.addr().relayUrl(), null);
  assert.equal(buyer.addr().relayUrl(), null);
  return {
    pair,
    gateway,
    viaHttps,
    direct: { endpoint: buyer, destination: seller.addr() },
    listeners: [seller, pair.server],
  };
}

interface Route {
  endpoint: BuyerEndpoint;
  destination: PeerAddress;
}

export async function httpsMultiple(
  t: TestContext,
  maxSessions = 2,
  options?: { native: BindNative; capacity: number },
) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const home = await mkdtemp(join(tmpdir(), 'gyblos-https-buyers-'));
  cleanup.defer(() => rm(home, { recursive: true, force: true }));
  const { pair, listeners, gateway, direct, viaHttps } = await peers(
    home,
    cleanup,
    options?.native,
  );
  const endpoints = [gateway.endpoint, direct.endpoint];
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const rig = await sellerRegistryRig(maxSessions, {
    depositAtomic: '10000',
    buyerCount: endpoints.length,
    buyerNodeIds: endpoints.map((endpoint) => endpoint.id().toString()),
    sellerNodeId: pair.seller.nodeId,
    prepareOpenings: false,
  });
  cleanup.defer(() => rm(rig.root, { recursive: true, force: true }));
  cleanup.defer(rig.dispose);
  const registry = await rig.open();
  cleanup.defer(registry.dispose);
  const quotes = await Promise.all(
    rig.buyers.map((row) =>
      batchOfferFixture(row.terms, rig.vm.seller, rig.now),
    ),
  );
  const offers = quotes[0]!;
  const engine = sharedEngine(offers, cleanup, options?.capacity ?? 2);
  const description = rig.buyers[0]!.terms;
  const host = await startSellerSessionHost({
    registry,
    description,
    owner: description.owner,
    nodeId: pair.seller.nodeId,
    now: rig.now,
    maxOperations: 4,
    offers: () => [offers.live],
  });
  cleanup.defer(host.close);
  const transport = serveSellerTransport(
    listeners,
    { free: undefined, batchSessions: host.service },
    {
      relayOnly: false,
      limits: { transport: TRANSPORT_LIMITS, maxFreeBuyers: 1 },
    },
  );
  cleanup.defer(transport.close);
  const connect = ({ endpoint, destination }: Route, index: number) => {
    const { buyer, terms, paths } = rig.buyers[index]!;
    const { quote, input, meter } = quotes[index]!;
    const observer = batchSessionObserver({ ...rig.options, terms, paths });
    const session = createBuyerBatchSession({
      endpoint,
      destination,
      terms,
      buyer,
      meter,
      now: rig.now,
      observe: observer.settlement,
      unresolved: async () => false,
      verify: async (signed) => {
        assert.equal(signed.offer.buyerNodeId, endpoint.id().toString());
        assert.equal(signed.offer.nodeId, pair.seller.nodeId);
      },
    });
    cleanup.defer(async () => {
      await session.disconnect();
      await session.settled();
    });
    return {
      terms,
      session,
      snapshot: () => buyer.snapshot(),
      open: async () => session.open(await quote(1)),
      ask: async (id: number, content: string, signal?: AbortSignal) =>
        session.execute(
          await quote(id),
          { ...input, messages: [{ role: FREE_CHAT_ROLES.USER, content }] },
          signal,
        ),
    };
  };
  return {
    gateway: connect(gateway, 0),
    direct: connect(direct, 1),
    directOverHttps: () => connect(viaHttps, 1),
    registry,
    vm: rig.vm,
    ...engine,
  };
}
