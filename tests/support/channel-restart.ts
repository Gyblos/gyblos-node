import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import {
  BLOCK_TEXT,
  blockTestMeter,
  configureBlockEngine,
} from './batch-block-product';
import { batchOfferFixture } from './batch-iroh-offer';
import { sessionRig } from './batch-session';
import { current } from './channel-beta';
import { endpoint, within } from './native-fixture';

async function localIdentity() {
  const secret = Array.from(randomBytes(32));
  const local = await endpoint(secret, [SESSION_BLOCKS.alpn]);
  try {
    return { secret, id: local.id().toString() };
  } finally {
    await local.close();
  }
}

export async function restartChannel(
  client: typeof current,
  server: typeof current,
  signal: AbortSignal,
) {
  const caller = await localIdentity();
  const seller = await localIdentity();
  const f = await sessionRig({
    buyerNodeId: caller.id,
    sellerNodeId: seller.id,
    depositAtomic: '10000',
  });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(f.root, { recursive: true, force: true }));
  await f.dispose();
  const home = { GYBLOS_HOME: join(f.root, 'channel') };
  f.buyerOptions.paths = batchSessionPathsIn(home, 'buyer');
  f.sellerOptions.paths = batchSessionPathsIn(home, 'seller');
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  configureBlockEngine(offers);
  const trust = { owner: f.terms.owner, nodeId: seller.id, now: f.now() };
  async function run(
    buyerPeer: typeof current,
    sellerPeer: typeof current,
    previous?: string,
  ) {
    await using stack = new AsyncDisposableStack();
    const wallet = await buyerPeer.createBatchBuyer(f.buyerOptions);
    stack.defer(() => wallet.dispose());
    const backend = await sellerPeer.createBatchSeller(f.sellerOptions);
    stack.defer(() => backend.dispose());
    if (previous) {
      assert.equal(wallet.snapshot().channelId, previous);
      assert.equal(wallet.snapshot().cumulativeAtomic, '160');
      assert.deepEqual(backend.snapshot(), wallet.snapshot());
    }
    const host = await sellerPeer.startSellerSessionHost({
      registry: {
        list: async () => [],
        permits: async (peer) => peer === caller.id,
        backend: () => ({
          inspect: () => sellerPeer.inspectBatchSession(f.sellerOptions.paths),
          create: async () => backend,
        }),
        async dispose() {},
      },
      description: f.terms,
      owner: f.terms.owner,
      nodeId: seller.id,
      maxOperations: 2,
      offers: () => [offers.live],
      now: f.now,
      blockTargetTokens: 2,
    });
    stack.defer(() => host.close());
    const remote = await endpoint(seller.secret, [SESSION_BLOCKS.alpn]);
    let transport:
      ReturnType<typeof sellerPeer.serveSellerTransport> | undefined;
    stack.defer(async () => {
      if (transport) await transport.close();
      else await remote.close();
    });
    transport = sellerPeer.serveSellerTransport(
      remote,
      { free: undefined, batchSessions: host.service },
      {
        relayOnly: false,
        limits: {
          transport: TRANSPORT_LIMITS,
          maxFreeBuyers: 1,
          maxConcurrentRequests: 2,
        },
      },
    );
    const local = await endpoint(caller.secret, [SESSION_BLOCKS.alpn]);
    stack.defer(() => local.close());
    const buyer = buyerPeer.createBuyerBatchSession({
      endpoint: local,
      destination: remote.addr(),
      terms: f.terms,
      buyer: wallet,
      meter: blockTestMeter,
      now: f.now,
      unresolved: async () => false,
      verify: async (offer) => {
        await buyerPeer.verifyOfferV2(offer, trust);
      },
      observe: f.sellerOptions.observe,
      openingQuote: await offers.quote(0),
    });
    stack.defer(async () => {
      await buyer.disconnect();
      await buyer.settled();
    });
    if (!previous) {
      const first = await within(
        buyer.execute(await offers.quote(1), offers.input, signal),
        12000,
      );
      await buyer.settled();
      assert.equal(first.text, BLOCK_TEXT);
      assert.equal(wallet.snapshot().cumulativeAtomic, '80');
    }
    const chunks: string[] = [];
    const reply = await within(
      buyer.execute(
        await offers.quote(previous ? 3 : 2),
        offers.input,
        signal,
        async (text) => {
          chunks.push(text);
        },
      ),
      12000,
    );
    await buyer.settled();
    assert.equal(reply.text, BLOCK_TEXT);
    assert.equal(chunks.join(''), BLOCK_TEXT);
    assert.equal(offers.generations(), previous ? 3 : 2);
    assert.deepEqual(f.calls, ['deposit']);
    const snapshot = wallet.snapshot();
    assert.equal(snapshot.reservedAtomic, '0');
    assert.equal(snapshot.cumulativeAtomic, previous ? '240' : '160');
    assert.deepEqual(backend.snapshot(), snapshot);
    if (previous) {
      const settled = await within(buyer.close(), 12000);
      assert.equal(settled.channelId, previous);
      assert.equal(settled.chargedAtomic, '240');
      assert.equal(settled.refundedAtomic, '9760');
    }
    return snapshot;
  }
  const snapshot = await run(client, server);
  for (const paths of [f.buyerOptions.paths, f.sellerOptions.paths]) {
    for (const peer of new Set([client, server, current])) {
      const stored = await peer.inspectBatchSession(paths);
      assert.deepEqual(stored?.terms, f.terms);
      assert.deepEqual(stored?.snapshot, snapshot);
      assert.equal(stored?.pending, false);
      assert.equal(stored?.blockWindow, undefined);
    }
  }
  await run(current, current, snapshot.channelId);
  assert.equal(f.calls.filter((call) => call === 'deposit').length, 1);
}
